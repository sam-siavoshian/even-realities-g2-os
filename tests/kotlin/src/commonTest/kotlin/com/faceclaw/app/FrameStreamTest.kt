package com.faceclaw.app

import kotlin.concurrent.Volatile
import kotlin.random.Random
import kotlin.test.*

private const val RIGHT_ARM = "AA:00:00:00:00:01"
private const val LEFT_ARM = "AA:00:00:00:00:02"
private const val WIDTH = 128
private const val HEIGHT = 64

private class SkippingClock(private val base: ProtocolPlatform) : ProtocolPlatform by base {
    @Volatile var offsetMs = 0L

    override fun elapsedRealtimeMs() = base.elapsedRealtimeMs() + offsetMs
}

private fun u16(bytes: ByteArray, at: Int) = (bytes[at].toInt() and 255) or ((bytes[at + 1].toInt() and 255) shl 8)

private const val LEFT = 0
private const val RIGHT = 1

private fun lensBit(arm: Int) = 1 shl arm

/**
 * One lens's side of the 0xf0 stream, as strict as g2flash's message_transport.c and
 * resource_cache.c: a gap or a bad record NACKs and poisons the context until a reset, an upload
 * over different bytes fails, and draws may only use resources that are present.
 */
private class FakeLens(private val arm: Int) {
    class Stream(val id: Int, val commands: ArrayList<ByteArray> = ArrayList())

    private var context = ArrayList<ByteArray>()
    private var contextValid = false
    private var active = false
    private var nextSequence = 0
    private var pending = ByteArray(0)
    private var ordinal = 0
    private var stream: Stream? = null
    val resources = HashMap<Int, ByteArray>()
    private val received = HashMap<Int, Int>()
    val screen = ByteArray(WIDTH / 2 * HEIGHT)
    var root = DrawProtocol.SCREEN
    /** What each PRESENT showed. */
    val shown = ArrayList<ByteArray>()
    val streams = ArrayList<Stream>()
    var nacks = 0

    /** Every command that ran, in order. */
    fun ran(): List<ByteArray> = streams.flatMap { it.commands }

    /** The replies to one packet. */
    fun receive(packet: ByteArray): List<ByteArray> {
        val replies = ArrayList<ByteArray>()
        val options = packet[8].toInt() and 255
        val sequence = packet[2].toInt() and 255
        if (options and 0x80 != 0) {
            if (pending.isNotEmpty()) abort(replies)
            stream = Stream(sequence).also { streams.add(it) }
            active = true; nextSequence = sequence; pending = ByteArray(0); ordinal = 0
        }
        if (!active || options and CfwTransport.BOTH and lensBit(arm) == 0) return replies
        if (sequence != nextSequence) { abort(replies); return replies }
        nextSequence = (nextSequence + 1) and 255
        pending += packet.copyOfRange(9, packet.size - 2)
        while (pending.size >= 5 && pending.size >= 5 + u16(pending, 1)) {
            val end = 5 + u16(pending, 1)
            record(pending.copyOf(end), replies)
            pending = pending.copyOfRange(end, pending.size)
            ordinal++
        }
        if (options and 0x40 != 0) {
            if (pending.isNotEmpty()) abort(replies)
            active = false
        }
        return replies
    }

    private fun abort(replies: ArrayList<ByteArray>) {
        nacks++
        replies.add(reply(true, stream!!.id, ordinal, 0, 0))
        contextValid = false; active = false; pending = ByteArray(0)
    }

    private fun record(record: ByteArray, replies: ArrayList<ByteArray>) {
        if (record[0].toInt() and CfwTransport.RESET_CONTEXT != 0) { context = ArrayList(); contextValid = true }
        var command: ByteArray? = null
        if (contextValid) {
            context.add(record)
            // With an earlier stream lost, this one inflates to nothing or to the wrong bytes.
            command = runCatching { inflateRecords(context).last() }.getOrNull()?.takeIf { CfwTransport.crc(it) == u16(record, 3) }
        }
        val ok = command != null && execute(command)
        if (ok) stream!!.commands.add(command)
        if (!ok) { contextValid = false; nacks++ }
        replies.add(reply(!ok, stream!!.id, ordinal, command?.size ?: 0, if (ok) u16(record, 3) else 0))
    }

    private fun execute(command: ByteArray): Boolean {
        when (command[0].toInt()) {
            CFW_MSG_EVICT_RESOURCE -> repeat(u16(command, 1)) {
                val id = u16(command, 3 + it * 2)
                resources.remove(id); received.remove(id)
            }
            CFW_MSG_UPLOAD_RESOURCE -> {
                var at = 3
                repeat(u16(command, 1)) {
                    val id = u16(command, at); val total = u16(command, at + 2) or (u16(command, at + 4) shl 16)
                    val offset = u16(command, at + 6); val length = u16(command, at + 8)
                    at += 10
                    val old = resources[id]
                    val have = received[id] ?: 0
                    if (old != null && old.size != total || offset > have) return false
                    val bytes = resources.getOrPut(id) { ByteArray(total) }
                    if (offset < have) {
                        if (length > have - offset) return false
                        for (i in 0 until length) if (bytes[offset + i] != command[at + i]) return false
                    } else {
                        command.copyInto(bytes, offset, at, at + length)
                        received[id] = offset + length
                    }
                    at += length
                }
            }
            DrawProtocol.PRESENT -> return runCatching { picture(0) }.onSuccess { shown.add(it) }.isSuccess
            DrawProtocol.DRAW -> return runCatching {
                DisplayListRenderer(resources).execute(command.copyOfRange(1, command.size), DisplayListRenderer.Target(screen, WIDTH, HEIGHT))
            }.isSuccess
            DrawProtocol.CREATE -> repeat(u16(command, 1)) {
                val at = 3 + it * 6; val id = u16(command, at)
                val surface = resources.getOrPut(id) { DrawProtocol.rawImage(u16(command, at + 2), u16(command, at + 4)) }
                received[id] = surface.size
            }
            DrawProtocol.ROOT -> {
                val id = DrawReader(command.copyOfRange(1, command.size)).readU16()
                if (id != DrawProtocol.SCREEN && received[id] != resources[id]?.size) return false
                root = id
            }
        }
        return true
    }

    /** What is on the lens [elapsedMs] after the last PRESENT. */
    fun picture(elapsedMs: Long): ByteArray = ByteArray(screen.size).also { composed ->
        DisplayListRenderer(resources).render(root, DisplayListRenderer.Target(screen, WIDTH, HEIGHT),
            DisplayListRenderer.Target(composed, WIDTH, HEIGHT), elapsedMs)
    }

    private fun reply(nack: Boolean, stream: Int, ordinal: Int, size: Int, checksum: Int): ByteArray {
        val body = byteArrayOf(if (nack) 3 else 1, stream.toByte(), ordinal.toByte(), (ordinal ushr 8).toByte(), lensBit(arm).toByte(),
            size.toByte(), (size ushr 8).toByte(), checksum.toByte(), (checksum ushr 8).toByte())
        val crc = CfwTransport.crc(body)
        return byteArrayOf(0xaa.toByte(), 0x12, 0, 11, 1, 1, CfwTransport.SID.toByte(), 0) + body + byteArrayOf(crc.toByte(), (crc ushr 8).toByte())
    }
}

/**
 * The left arm's link and the lens-to-lens bridge behind it. Packets for the right lens and all
 * replies wait in a queue and arrive on their own thread, as on a phone, never inside writeFrames.
 */
private class GlassesLink(platform: ProtocolPlatform) : SessionLink {
    lateinit var core: GlassesSessionCore
    val left = FakeLens(LEFT)
    val right = FakeLens(RIGHT)
    private val cond = platform.createCondition()
    private val inbox = ArrayDeque<Pair<String, ByteArray>>()
    /** On the way to the right lens. */
    private val bridge = ArrayDeque<ByteArray>()
    private var sequence = 0
    private var running = true
    /** Return true to lose this packet from / this reply to the phone. */
    @Volatile var losePacket: (ByteArray) -> Boolean = { false }
    @Volatile var loseReply: (ByteArray) -> Boolean = { false }
    /** While set, replies queue up instead of being delivered. */
    @Volatile var hold = false
    /** While set, packets for the right lens stay on the bridge. */
    @Volatile var holdBridge = false
    /** Writes left before the link drops mid-frame, or -1. */
    @Volatile var packetsUntilDrop = -1
    @Volatile var connects = 0
    /** Every 0xf0 packet the phone wrote, with the arm it went to. */
    val written = ArrayList<Pair<Int, ByteArray>>()

    fun <T> locked(action: () -> T): T = cond.withLock(action)

    init {
        startThread("fake-glasses", true) {
            while (true) {
                val next = cond.withLock {
                    while (running) {
                        if (!holdBridge) while (bridge.isNotEmpty()) deliver(bridge.removeFirst(), right)
                        if (inbox.isNotEmpty() && !hold) break
                        cond.awaitMs(2)
                    }
                    if (!running) return@startThread
                    inbox.removeFirst()
                }
                core.onNotification(next.first, BleProtocol.NOTIFY_CHAR_UUID, next.second)
            }
        }
    }

    private fun deliver(packet: ByteArray, lens: FakeLens) {
        for (reply in lens.receive(packet)) if (!loseReply(reply)) inbox.addLast(LEFT_ARM to reply)
    }

    override fun writeFrames(address: String, characteristicUuid: String, frames: List<ByteArray>, mode: GattWriteMode, timeoutMs: Int): Boolean {
        val sid = frames[0][6].toInt() and 255
        if (sid != CfwTransport.SID) {
            val magic = BleProtocol.parseFrame(frames[0]).msgSeq
            val body = BleProtocol.encodeVarintField(1, if (sid == BleProtocol.SID_SECURITY_AUTH) 4 else 1) + BleProtocol.encodeVarintField(2, magic) +
                (if (sid == BleProtocol.SID_SECURITY_AUTH) byteArrayOf(0x1a, 0) else ByteArray(0))
            cond.withLock { inbox.addLast(LEFT_ARM to BleProtocol.framePb(body, sid, 0, sequence++)[0]); cond.signalAll() }
            return true
        }
        val arm = if (address == LEFT_ARM) LEFT else RIGHT
        for (packet in frames) {
            if (packetsUntilDrop == 0) { packetsUntilDrop = -1; drop(); return false }
            if (packetsUntilDrop > 0) packetsUntilDrop--
            cond.withLock {
                written.add(arm to packet)
                if (losePacket(packet)) return@withLock
                deliver(packet, left)
                bridge.addLast(packet)
                cond.signalAll()
            }
        }
        return true
    }

    /** What was on its way is gone with the connection. */
    fun drop() = cond.withLock { inbox.clear(); bridge.clear() }

    override fun connect(address: String, timeoutMs: Int): Boolean { connects++; return true }
    override fun isConnected(address: String) = true
    override fun requestHighPriority(address: String) {}
    override fun requestMtu(address: String, mtu: Int, timeoutMs: Int) = true
    override fun negotiatedMtu(address: String) = 247
    override fun discoverServices(address: String, timeoutMs: Int) = true
    override fun enableNotifications(address: String, characteristicUuid: String, enable: Boolean, timeoutMs: Int) = true
    override fun disconnect(address: String) {}
    override fun close() = cond.withLock { running = false; cond.signalAll() }
    override fun isBonded(address: String) = true
    override fun prepareBenchmarkLink(address: String, mode: Int) {}
    override fun recordDisplayFrameSent() {}
    override fun keepsLinkAfterDisconnect() = false
    override fun releaseFromPeer(address: String, characteristicUuid: String, request: ByteArray, timeoutMs: Int) = true
}

private class QuietHost(private val platform: ProtocolPlatform) : SessionHost {
    private var done: Latch? = null
    private val lock = platform.createLock()
    private val lines = ArrayList<String>()

    fun has(text: String) = lock.withLock { lines.any { text in it } }
    fun tail() = lock.withLock { lines.takeLast(25).joinToString("\n") }
    override fun postToMain(action: () -> Unit) = action()
    override fun currentThreadDispatcher() = SessionDispatcher { it() }
    override fun isPhoneLocked() = false
    override fun setScreenWakeLock(on: Boolean) {}
    override fun isEvenAppActive() = false
    override fun startWorker(body: () -> Unit) {
        val latch = Latch(1, platform)
        done = latch
        startThread("frame-stream-session", true) { try { body() } finally { latch.countDown() } }
    }
    override fun joinWorker(timeoutMs: Long) { done?.await(timeoutMs) }
    override fun log(level: SessionLogLevel, tag: String, message: String, error: Throwable?) { lock.withLock { lines.add(message) } }
}

private class FrameListener(platform: ProtocolPlatform) : FaceclawBleCommunicatorListener {
    private val lock = platform.createLock()
    private val outcomes = ArrayList<Pair<Int, String>>()

    fun finished() = lock.withLock { outcomes.toList() }
    override fun onStateChange(phase: String?, status: String?) {}
    override fun onRingEvent(kind: String?, containerName: String?, eventType: Int, eventSource: Int, systemExitReasonCode: Int, frameId: Int, ringTick: Long, ringType: Int, ringAux: Int, ringSpeed: Int) {}
    override fun onBatteryState(headsetBattery: Int, headsetCharging: Int, ringBattery: Int, ringCharging: Int) {}
    override fun onCaseState(caseBattery: Int, caseCharging: Int, caseDocked: Boolean) {}
    override fun onSilentMode(silent: Boolean) {}
    override fun onWearState(wearing: Boolean) {}
    override fun onPhoneLockState(locked: Boolean) {}
    override fun onEvenAppConflict(message: String?) {}
    override fun onFrameMetrics(paintMs: Int, transmitMs: Int, tileCount: Int) {}
    override fun onFrameFinished(frameId: Int, outcome: String?) { lock.withLock { outcomes.add(frameId to (outcome ?: "")) } }
    override fun onFirmwareInfo(leftVersion: String?, rightVersion: String?, extension: String?) {}
}

private class StreamSession {
    val clock = SkippingClock(testPlatform())
    val link = GlassesLink(clock)
    val host = QuietHost(clock)
    val listener = FrameListener(clock)
    val core = GlassesSessionCore(link, host, FrameTimingsCore(clock), clock, RIGHT_ARM, LEFT_ARM, "")
    /** What the glasses must show for the last frame submitted, from a compositor of its own. */
    @Volatile var expected = ByteArray(0)
    private val reference = SurfaceCompositor(false)

    init {
        link.core = core
        core.setListener(listener)
        for (compositor in listOf(core.compositor, reference)) compositor.configureScreen(WIDTH, HEIGHT)
        core.configureCompositorScreen(WIDTH, HEIGHT)
        core.configureSurface("app", 0, 0, WIDTH, HEIGHT, 0, SurfaceCompositor.TRANSPARENCY_OPAQUE)
        reference.configureSurface("app", 0, 0, WIDTH, HEIGHT, 0, SurfaceCompositor.TRANSPARENCY_OPAQUE)
    }

    /** [skipOnlyWhen]: pass the time only while this holds (called with the session's lock held). */
    fun waitFor(what: String, timeoutMs: Long = 8_000, skipWhenStuck: Boolean = false, skipOnlyWhen: () -> Boolean = { true }, condition: () -> Boolean) {
        val real = testPlatform()
        val start = real.elapsedRealtimeMs()
        var lastSkip = start
        while (!condition()) {
            val now = real.elapsedRealtimeMs()
            if (now - start > timeoutMs) fail("never: $what; finished=${listener.finished().takeLast(6)}\n${host.tail()}")
            // Nothing for a while: let the ACK deadline or the reconnect delay pass.
            if (skipWhenStuck && now - lastSkip > 60) {
                core.monitor.withLock { if (skipOnlyWhen()) clock.offsetMs += CfwMessageWindow.ACK_STALL_MS / 2 }
                lastSkip = now
            }
            sleepMs(2)
        }
    }

    fun start(): StreamSession {
        assertTrue(core.start())
        waitFor("layout") { core.monitor.withLock { core.fixedLayoutCreated } }
        core.monitor.withLock { core.customFirmwareDetected = true }
        return this
    }

    /** [image] is a retained drawing, so it reaches the glasses as a cached resource of its own. */
    fun submit(id: Int, pixels: ByteArray, image: ByteArray? = null) {
        val fingerprint = "frame-$id"
        val draws = image?.let { ArrayByteReader(it) }
        val frame = reference.applyAndComposite("app", ArrayByteReader(pixels), 0, 0, WIDTH, HEIGHT, fingerprint, image?.let { ArrayByteReader(it) })
        val scene = frame.shellScene
        expected = scene.flatten(BmpUtil.pack4bppFromGray8(frame.screenGray, WIDTH, HEIGHT), WIDTH, HEIGHT, scene.layers.size)
        core.submitSurfaceFrame(ArrayByteReader(pixels), "app", 0, 0, WIDTH, HEIGHT, fingerprint, 0, id, draws)
    }

    /** The shell's layers over the app: [layers] as key and gray pixels, each 64x32. */
    fun submitShell(id: Int, vararg layers: Pair<Int, ByteArray>) {
        var bytes = DrawProtocol.word(layers.size)
        for ((key, pixels) in layers) {
            for (field in listOf(key, 16, 8, 64, 32, 256, 0, 0)) bytes += DrawProtocol.word(field) // x, y, size, undimmed, no drawings, no depth
            bytes += pixels
        }
        bytes += DrawProtocol.word(0)
        reference.setShellScene(ArrayByteReader(bytes))
        val frame = reference.composite()
        expected = frame.shellScene.composed(BmpUtil.pack4bppFromGray8(frame.screenGray, WIDTH, HEIGHT), WIDTH, HEIGHT, false)
        core.submitShellScene(ArrayByteReader(bytes), 0, id)
    }

    fun awaitShown(skipWhenStuck: Boolean = false, skipOnlyWhen: (() -> Boolean)? = null) =
        waitFor("the last frame on the glasses", 20_000, skipWhenStuck || skipOnlyWhen != null, skipOnlyWhen ?: { true }) {
            link.locked { listOf(link.left, link.right).all { it.shown.lastOrNull()?.contentEquals(expected) == true } } &&
                core.monitor.withLock { core.inFlightMessages.none { it.imageUpdateId > 0 } && !core.hasPendingImageLocked() }
        }

    /** With nothing lost, both lenses must have run the same commands in the same order. */
    fun assertLensesAgree() = link.locked {
        val left = link.left.ran(); val right = link.right.ran()
        assertEquals(left.size, right.size)
        for ((i, command) in left.withIndex()) assertContentEquals(command, right[i], "command $i")
        assertEquals(0, link.left.nacks + link.right.nacks)
    }

    fun close() { core.close(); link.close() }
}

private fun retainedImage(random: Random, size: Int): ByteArray {
    val header = byteArrayOf(DrawRecordKind.TRANSPARENT_IMAGE.toByte()) + DrawProtocol.word(random.nextInt(WIDTH - size)) +
        DrawProtocol.word(random.nextInt(HEIGHT - size)) + DrawProtocol.word(size) + DrawProtocol.word(size) + DrawProtocol.word(0) +
        byteArrayOf(0, 0, 0) + DrawProtocol.word(0)
    return header + random.nextBytes(size * size)
}

/** A white bar resting at [to], or sliding there [from] somewhere else. */
private fun bar(to: Int, from: Int = to): ByteArray {
    val call = byteArrayOf(DRAW_OP_ROUNDED_RECT.toByte()) + DrawProtocol.word(0) +
        ExtendedVarint.write(DrawValue.animate(from, to, 100)) + ExtendedVarint.signed(8) +
        DrawProtocol.word(16) + DrawProtocol.word(8) + DrawProtocol.word(0) + byteArrayOf(15, 15, DRAW_ROUNDED_RECT_NO_OUTSIDE.toByte())
    // Placement, size, depth, timeline token and elapsed time, no resources, one call.
    val body = DrawProtocol.word(0) + DrawProtocol.word(0) + DrawProtocol.word(WIDTH) + DrawProtocol.word(HEIGHT) + ByteArray(9) +
        DrawProtocol.word(0) + DrawProtocol.word(1) + call
    return byteArrayOf(DrawRecordKind.DISPLAY_LIST.toByte()) + DrawProtocol.word(body.size) + DrawProtocol.word(0) + body
}

private fun menuRow(row: Int): ByteArray = ByteArray(WIDTH * HEIGHT).also { pixels ->
    for (y in 0 until HEIGHT) for (x in 0 until WIDTH)
        pixels[y * WIDTH + x] = (if (y / 8 == row % 8) 96 else if ((x * 7 + y / 8 * 13) % 11 < 3 && y % 8 in 2..5) 208 else 0).toByte()
}

class FrameStreamTest {
    private val evict = byteArrayOf(CFW_MSG_EVICT_RESOURCE.toByte(), 1, 0, 5, 0)
    private val upload = byteArrayOf(CFW_MSG_UPLOAD_RESOURCE.toByte(), 1, 0)
    private val draw = byteArrayOf(DrawProtocol.DRAW.toByte(), 0, 0)
    private val present = byteArrayOf(DrawProtocol.PRESENT.toByte())
    private val detach = DrawProtocol.root(DrawProtocol.SCREEN)

    @Test fun splitKeepsOrderAndStartsAStreamAtAnUnsafeEviction() {
        assertEquals(emptyList(), CfwFrameStreams.split(emptyList()))
        assertEquals(listOf(listOf(detach, evict, upload, draw, present)), CfwFrameStreams.split(listOf(detach, evict, upload, draw, present)))
        assertEquals(listOf(listOf(evict, evict, upload)), CfwFrameStreams.split(listOf(evict, evict, upload)))
        assertEquals(listOf(listOf(detach, evict, upload, draw), listOf(evict, upload, present)),
            CfwFrameStreams.split(listOf(detach, evict, upload, draw, evict, upload, present)))
        val live = DrawProtocol.root(3)
        assertEquals(listOf(listOf(live), listOf(evict)), CfwFrameStreams.split(listOf(live, evict)))
    }

    @Test fun splitBoundsAStreamsSizeWithoutSplittingACommand() {
        val half = ByteArray(CfwFrameStreams.MAX_STREAM_BYTES / 2)
        val huge = ByteArray(CfwTransport.MAX_MESSAGE)
        assertEquals(listOf(listOf(half, half), listOf(present)), CfwFrameStreams.split(listOf(half, half, present)))
        assertEquals(listOf(listOf(draw), listOf(huge), listOf(present)), CfwFrameStreams.split(listOf(draw, huge, present)))
    }

    @Test fun everyCommandNeedsBothLensesByItsOwnOrdinal() {
        val commands = listOf(upload, draw, present)
        val message = OutboundMessage("image", "t", CfwTransport.SID, 0, 100, commands[0], 500, 0, true, commands.drop(1))
        fun ack(ordinal: Int, lens: Int, stream: Int = 100, nack: Boolean = false, size: Int = commands[ordinal].size) =
            CfwTransport.Ack(nack, stream, ordinal, lens, size, CfwTransport.crc(commands[ordinal]))
        for (ordinal in 0..1) for (lens in 1..2) assertFalse(message.acceptCfwAck(ack(ordinal, lens)))
        assertFalse(message.acceptCfwAck(ack(2, 1)))
        assertFalse(message.acceptCfwAck(ack(2, 2, size = 9)))
        assertFalse(message.acceptCfwAck(CfwTransport.Ack(false, 100, 3, 2, 1, 0)), "no such command")
        assertEquals(1, message.cfwAckLenses)
        assertTrue(message.acceptCfwAck(ack(2, 2)))
        assertFalse(message.acceptCfwAck(ack(1, 1, nack = true)))
        assertTrue(message.cfwRetryPending)
        message.prepareCfwReplay(101)
        assertEquals(0, message.cfwAckLenses)
        for (ordinal in 0..2) for (lens in 1..2) assertFalse(message.acceptCfwAck(ack(ordinal, lens)), "old attempt")
        assertFalse(message.isCfwAcked)
        assertFailsWith<IllegalArgumentException> { OutboundMessage("t", "t", 1, 0, 1, draw, 1, 0, true, listOf(draw)) }
    }

    @Test fun anEvictionAnywhereInAStreamWaitsForAnEmptyWindow() {
        fun message(vararg commands: ByteArray) =
            OutboundMessage("image", "t", CfwTransport.SID, 0, 100, commands[0], 500, 0, true, commands.drop(1))
        assertFalse(CfwMessageWindow.canSend(listOf(message(draw, present)), message(detach, evict, upload)))
        assertTrue(CfwMessageWindow.canSend(emptyList(), message(detach, evict, upload)))
        assertTrue(CfwMessageWindow.canSend(listOf(message(detach, evict)), message(draw, present)))
    }

    @Test fun aSharedStreamDecodesToTheSameCommandsAsSeparateOnes() {
        val random = Random(11)
        val transport = CfwTransport(testPlatform())
        try {
            for (mtu in listOf(23, 247, 517)) {
                transport.reset()
                val decoder = FakeLens(LEFT)
                val sent = List(12) { List(1 + random.nextInt(9)) { ByteArray(1 + random.nextInt(900)).also { bytes ->
                    if (random.nextBoolean()) random.nextBytes(bytes)
                    bytes[0] = 0 // a type the fake decodes but does not execute
                } } }
                for ((i, commands) in sent.withIndex()) for (packet in transport.encode(commands, 250 + i and 255, CfwTransport.BOTH, mtu)) {
                    assertTrue(packet.size <= mtu - 3)
                    decoder.receive(packet)
                }
                assertEquals(0, decoder.nacks)
                sent.zip(decoder.streams).forEach { (want, got) ->
                    assertEquals(want.size, got.commands.size)
                    want.zip(got.commands).forEach { (a, b) -> assertContentEquals(a, b) }
                }
            }
            assertFailsWith<IllegalArgumentException> { transport.encode(emptyList(), 1, 3, 247) }
        } finally { transport.close() }
    }

    @Test fun aFrameTakesOneWindowSlotAndShowsTheSamePixels() {
        val s = StreamSession().start()
        try {
            for (id in 1..12) {
                s.submit(id, menuRow(id), if (id % 3 == 0) retainedImage(Random(id), 20) else null)
                s.awaitShown()
                s.waitFor("frame $id finished") { s.listener.finished().any { it.first == id } }
            }
            val frames = s.link.locked { s.link.left.streams.filter { stream -> stream.commands.any { it.contentEquals(present) } } }
            assertEquals(12, frames.size)
            assertTrue(frames.all { it.commands.last().contentEquals(present) })
            assertTrue(frames.any { it.commands.size >= 4 }, "a frame that used to need more than the window")
            assertEquals((1..12).map { it to "sent" }, s.listener.finished())
            s.assertLensesAgree()
            assertTrue(s.link.locked { s.link.written.all { (arm, packet) -> arm == LEFT && packet[8].toInt() and CfwTransport.BOTH == CfwTransport.BOTH } })
        } finally { s.close() }
    }

    @Test fun newerFramesReplaceUnsentOnesWhileAcksAreLate() {
        val s = StreamSession().start()
        try {
            s.submit(1, menuRow(1)); s.awaitShown()
            val before = s.link.locked { s.link.left.shown.size }
            s.link.hold = true
            for (id in 2..40) { s.submit(id, menuRow(id)); sleepMs(3) }
            sleepMs(50)
            val limit = s.core.connectionOptions.MAX_FRAMES_IN_FLIGHT
            assertEquals(limit, s.link.locked { s.link.left.shown.size } - before, "frames sent without an ACK")
            s.link.hold = false
            s.awaitShown()
            assertTrue(s.link.locked { s.link.left.shown.size } - before <= limit + 1, "only the newest frame follows")
            s.waitFor("every frame finished") { s.listener.finished().size == 40 }
            assertEquals((1..40).toSet(), s.listener.finished().map { it.first }.toSet())
            assertEquals("sent", s.listener.finished().single { it.first == 40 }.second)
        } finally { s.close() }
    }

    @Test fun aPictureTheAnimationAlreadyEndsOnIsNotSent() {
        val s = StreamSession().start()
        fun presents() = s.link.locked { s.link.left.shown.size }
        /** Submit a frame; whether it was sent. */
        fun sent(id: Int, pixels: ByteArray, bar: ByteArray): Boolean {
            val before = presents()
            s.submit(id, pixels, bar)
            s.waitFor("frame $id finished") { s.listener.finished().any { it.first == id } }
            s.link.locked { for (lens in listOf(s.link.left, s.link.right)) assertContentEquals(s.expected, lens.picture(1_000), "frame $id") }
            s.waitFor("frame $id displayed") { s.core.monitor.withLock { s.core.desiredFrameDisplayedLocked() } }
            return presents() > before
        }
        try {
            assertTrue(sent(1, menuRow(1), bar(40, from = 8)))
            assertFalse(sent(2, menuRow(1), bar(40)), "the slide ends on this picture")
            assertFalse(sent(3, menuRow(1), bar(40)), "asked for again")
            assertTrue(sent(4, menuRow(1), bar(40, from = 72)), "another slide to the same place")
            assertTrue(sent(5, menuRow(1), bar(48)), "another place")
            assertTrue(sent(6, menuRow(1), bar(40, from = 48)))
            assertTrue(sent(7, menuRow(2), bar(40)), "other pixels underneath")
            assertTrue(sent(8, menuRow(2), bar(24, from = 40)))
            s.core.monitor.withLock { s.core.clearMessagesOfKindLocked("image") }
            assertTrue(sent(9, menuRow(2), bar(24)), "nothing known to be on the glasses")
            assertTrue(sent(10, menuRow(2), bar(48, from = 24)))
            s.core.monitor.withLock { s.core.lastEnqueuedFingerprint = "" }
            assertTrue(sent(11, menuRow(2), bar(48)), "something else drew over the glasses' picture")
        } finally { s.close() }
    }

    @Test fun aSettledPictureDoesNotTakeTheNextFramesPlaceWhileAcksAreLate() {
        val s = StreamSession().start()
        try {
            s.submit(1, menuRow(1)); s.awaitShown()
            val before = s.link.locked { s.link.left.shown.size }
            s.link.hold = true
            s.submit(2, menuRow(1), bar(40, from = 8))
            s.waitFor("the slide") { s.link.locked { s.link.left.shown.size } == before + 1 }
            s.submit(3, menuRow(1), bar(40))
            s.waitFor("the settled frame dropped") { s.listener.finished().any { it.first == 3 } }
            s.submit(4, menuRow(1), bar(72, from = 40))
            s.waitFor("the next slide, sent without waiting") { s.link.locked { s.link.left.shown.size } == before + 2 }
            s.link.hold = false
            s.waitFor("both slides finished") { s.listener.finished().map { it.first }.containsAll(listOf(2, 4)) }
            s.link.locked { assertContentEquals(s.expected, s.link.right.picture(1_000)) }
        } finally { s.close() }
    }

    @Test fun lostPacketsAndAcksReplayToTheSamePixels() {
        for (seed in 1..4) {
            val s = StreamSession().start()
            val random = Random(seed)
            try {
                for (id in 1..25) {
                    // At most one fault per frame, so the retry limit is not what this tests.
                    val fault = random.nextInt(4)
                    var skip = random.nextInt(4)
                    s.link.losePacket = { _ -> fault == 1 && skip-- == 0 }
                    s.link.loseReply = { _ -> fault == 2 && skip-- == 0 }
                    s.submit(id, if (random.nextInt(3) == 0) random.nextBytes(WIDTH * HEIGHT) else menuRow(random.nextInt(8)),
                        if (random.nextBoolean()) retainedImage(random, 40) else null)
                    s.awaitShown(skipWhenStuck = true)
                }
                assertTrue(s.host.has("CFW recovery"), "seed $seed never lost anything")
                assertFalse(s.host.has("Transport failure"), s.host.tail())
            } finally { s.close() }
        }
    }

    @Test fun fullCacheEvictionsReplaySafely() {
        val s = StreamSession().start()
        val random = Random(5)
        try {
            // Noise images fill the 320 KiB arena, so later frames evict and reuse IDs.
            fun evictions() = s.link.locked { s.link.left.streams.count { stream -> stream.commands.any { CfwFrameStreams.isEviction(it) } } }
            var id = 0
            // The first upload evicts every ID, to start from a known cache.
            while (evictions() < 2) { s.submit(++id, menuRow(id), retainedImage(random, 60)); s.awaitShown() }
            repeat(40) {
                id++
                val fault = id % 5 == 0
                var lose = fault
                s.link.loseReply = { _ -> lose.also { lose = false } }
                s.submit(id, menuRow(id), retainedImage(random, 60))
                s.awaitShown(skipWhenStuck = fault)
            }
            assertTrue(evictions() > 20, "evictions=${evictions()}")
            assertFalse(s.host.has("Transport failure"), s.host.tail())
        } finally { s.close() }
    }

    /** Each opening is a new layer that takes over the last one's surface, so what that holds has to be right. */
    @Test fun aMenuOpenedAgainAndAgainIsRightDespiteLossesAndAReconnect() {
        val s = StreamSession().start()
        val random = Random(9)
        fun menu(row: Int) = ByteArray(64 * 32) { (if (it / 64 / 8 == row) 240 else it % 64 * 3).toByte() }
        fun creates() = s.link.locked { s.link.left.ran().count { it[0].toInt() == DrawProtocol.CREATE } }
        var id = 0; var key = 10
        fun openAndClose() {
            key++
            for (row in 0..2) { s.submitShell(++id, key to menu(row)); s.awaitShown(skipWhenStuck = true) }
            s.submitShell(++id); s.awaitShown(skipWhenStuck = true)
        }
        try {
            s.submit(++id, menuRow(1)); s.awaitShown()
            repeat(3) { openAndClose() }
            assertEquals(1, creates(), "one surface serves every opening")
            repeat(12) {
                var skip = random.nextInt(8)
                if (it % 2 == 0) s.link.losePacket = { skip-- == 0 } else s.link.loseReply = { skip-- == 0 }
                openAndClose()
            }
            assertTrue(s.host.has("CFW recovery"))
            val connects = s.link.connects
            s.link.packetsUntilDrop = 0
            s.submitShell(++id, ++key to menu(1))
            s.waitFor("reconnect", 20_000, skipWhenStuck = true) { s.link.connects > connects }
            s.core.monitor.withLock { s.core.customFirmwareDetected = true }
            repeat(3) { openAndClose() }
        } finally { s.close() }
    }

    @Test fun aDropMidFrameReconnectsAndRedrawsEverything() {
        val s = StreamSession().start()
        try {
            s.submit(1, menuRow(1), retainedImage(Random(1), 30)); s.awaitShown()
            val connects = s.link.connects
            s.link.packetsUntilDrop = 2
            s.submit(2, Random(2).nextBytes(WIDTH * HEIGHT), retainedImage(Random(3), 50))
            s.waitFor("reconnect", 20_000, skipWhenStuck = true) { s.link.connects > connects }
            s.core.monitor.withLock { s.core.customFirmwareDetected = true }
            s.submit(3, menuRow(3), retainedImage(Random(4), 30))
            s.awaitShown(skipWhenStuck = true)
            s.waitFor("both frames finished", skipWhenStuck = true) { s.listener.finished().map { it.first }.containsAll(listOf(2, 3)) }
        } finally { s.close() }
    }

    @Test fun framesFromSeveralThreadsWithLateAcksEndOnTheLastOne() {
        val s = StreamSession().start()
        val submit = testPlatform().createLock()
        var id = 0
        val done = Latch(3, testPlatform())
        try {
            repeat(3) { thread ->
                startThread("submitter-$thread", true) {
                    val random = Random(thread)
                    repeat(60) {
                        submit.withLock { id++; s.submit(id, menuRow(random.nextInt(8)), if (random.nextBoolean()) retainedImage(random, 24) else null) }
                        if (thread == 0) s.link.hold = !s.link.hold
                        sleepMs(random.nextLong(4))
                    }
                    done.countDown()
                }
            }
            assertTrue(done.await(20_000))
            s.link.hold = false
            s.awaitShown()
            s.waitFor("every frame finished") { s.listener.finished().size == 180 }
            assertEquals(180, s.listener.finished().distinctBy { it.first }.size, "each frame finishes once")
            assertFalse(s.host.has("communicator loop error"), s.host.tail())
        } finally { s.close() }
    }

    @Test fun framesDroppedUnderLoadNeverReorderALens() {
        for (seed in 1..6) {
            val s = StreamSession().start()
            val random = Random(seed)
            try {
                for (id in 1..150) {
                    s.link.holdBridge = random.nextInt(3) == 0
                    s.link.hold = random.nextInt(4) == 0
                    when (random.nextInt(6)) {
                        0 -> s.core.playBuzzerSequence(byteArrayOf(5, 4, 1, id.toByte()))
                        // Drops what is in flight, which may still arrive.
                        1 -> s.core.monitor.withLock { s.core.clearMessagesOfKindLocked("image") }
                    }
                    s.submit(id, menuRow(random.nextInt(8)), if (random.nextBoolean()) retainedImage(random, 24) else null)
                    sleepMs(random.nextLong(5))
                }
                s.link.hold = false; s.link.holdBridge = false
                s.awaitShown()
                s.waitFor("both lenses drained") { s.link.locked { s.link.left.ran().size == s.link.right.ran().size } }
                s.assertLensesAgree()
            } finally { s.close() }
        }
    }

    @Test fun anEvictionWaitsForTheSlowerLens() {
        val s = StreamSession().start()
        val random = Random(5)
        fun evictions(lens: FakeLens) = lens.ran().count { CfwFrameStreams.isEviction(it) }
        try {
            var id = 0
            // Fill the cache until frames evict.
            while (s.link.locked { evictions(s.link.left) } < 2) { s.submit(++id, menuRow(id), retainedImage(random, 60)); s.awaitShown() }
            s.link.holdBridge = true
            val before = s.link.locked { evictions(s.link.left) }
            repeat(4) { s.submit(++id, menuRow(id), retainedImage(random, 60)); sleepMs(30) }
            // The first of these may evict; the next has to wait, though the left lens is long done.
            assertTrue(s.link.locked { evictions(s.link.left) } <= before + 1, "evicted past the right lens")
            s.link.holdBridge = false
            s.awaitShown()
            s.assertLensesAgree()
        } finally { s.close() }
    }

    @Test fun aLensThatNeverAnswersEndsTheSessionAndBothLensesAreRedrawn() {
        val s = StreamSession().start()
        try {
            s.submit(1, menuRow(1)); s.awaitShown()
            val connects = s.link.connects
            s.link.holdBridge = true
            s.submit(2, menuRow(2))
            s.waitFor("reconnect", 20_000, skipWhenStuck = true) { s.link.connects > connects }
            s.link.drop(); s.link.holdBridge = false
            s.core.monitor.withLock { s.core.customFirmwareDetected = true }
            s.submit(3, menuRow(3), retainedImage(Random(3), 30))
            s.awaitShown(skipWhenStuck = true)
        } finally { s.close() }
    }

    @Test fun losingEitherArmMidFrameRedrawsBothAfterReconnecting() {
        for (address in listOf(LEFT_ARM, RIGHT_ARM)) {
            val s = StreamSession().start()
            try {
                s.submit(1, menuRow(1), retainedImage(Random(1), 30)); s.awaitShown()
                val connects = s.link.connects
                s.link.holdBridge = true
                s.submit(2, menuRow(2))
                s.link.drop()
                s.core.onConnectionStateChange(address, false)
                s.link.holdBridge = false
                s.waitFor("reconnect", 20_000, skipWhenStuck = true) { s.link.connects > connects }
                s.core.monitor.withLock { s.core.customFirmwareDetected = true }
                s.submit(3, menuRow(3), retainedImage(Random(4), 30))
                s.awaitShown(skipWhenStuck = true)
                s.waitFor("both frames finished", skipWhenStuck = true) { s.listener.finished().map { it.first }.containsAll(listOf(2, 3)) }
            } finally { s.close() }
        }
    }
}
