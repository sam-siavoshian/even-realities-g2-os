package com.faceclaw.app

import kotlin.jvm.JvmField

/** Mutable attempt state, owned by the communicator and guarded by its lock. */
class OutboundMessage(
    @JvmField val kind: String?,
    @JvmField val label: String?,
    @JvmField val sid: Int,
    @JvmField val flag: Int,
    @JvmField var magic: Int,
    message: ByteArray?,
    @JvmField val ackTimeoutMs: Int,
    @JvmField val tileIndex: Int,
    @JvmField val isLeftArmMessage: Boolean,
    /** CFW only: further commands sent in the same stream after [message] (see [CfwFrameStreams]). */
    followingCommands: List<ByteArray> = emptyList(),
) {
    @JvmField val message: ByteArray = message?.copyOf() ?: ByteArray(0)
    /** [message] and what follows it. Each is one record, ACKed by its index here. */
    @JvmField val commands: List<ByteArray> = listOf(this.message) + followingCommands.map { it.copyOf() }
    private val checksums = IntArray(commands.size) { if (sid == CfwTransport.SID) CfwTransport.crc(commands[it]) else 0 }
    private val ackLenses = IntArray(commands.size)
    val cfwChecksum: Int get() = checksums[0]
    /** The lenses that have ACKed every command. */
    var cfwAckLenses: Int
        get() = ackLenses.fold(CfwTransport.BOTH) { lenses, acked -> lenses and acked }
        set(value) = ackLenses.fill(value)
    /** The lenses that must ACK this attempt: both on a G2, whichever the message went to on a G1. */
    @JvmField var cfwRequiredLenses = CfwTransport.BOTH
    @JvmField var cfwRetries = 0
    @JvmField var cfwRetryPending = false
    @JvmField var imageUpdateId = 0
    @JvmField var imageMessageNumber = 0
    @JvmField var imageMessageCount = 0
    @JvmField var sentAtMs = 0L
    @JvmField var writeStartedAtMs = 0L
    @JvmField var ackDeadlineAtMs = 0L
    @JvmField var ackPayload = ByteArray(0)
    @JvmField var onSent: MessageCallback? = null
    @JvmField var onAck: MessageCallback? = null
    @JvmField var onTimeout: MessageCallback? = null

    init {
        require(followingCommands.isEmpty() || sid == CfwTransport.SID) { "only CFW streams carry several commands" }
    }

    /** NACK names this attempt's sequence, even without a decoded size. */
    fun acceptCfwAck(ack: CfwTransport.Ack?): Boolean {
        if (
            ack == null ||
                sid != CfwTransport.SID ||
                magic != ack.streamId ||
                ack.messageId !in commands.indices ||
                (ack.lens != 1 && ack.lens != 2)
        )
            return false
        if (ack.nack) {
            cfwRetryPending = true
            return false
        }
        if (commands[ack.messageId].size != ack.size || checksums[ack.messageId] != ack.checksum) return false
        ackLenses[ack.messageId] = ackLenses[ack.messageId] or ack.lens
        return !cfwRetryPending && isCfwAcked
    }

    val isCfwAcked: Boolean get() = cfwAckLenses and cfwRequiredLenses == cfwRequiredLenses

    /** Replace an attempt atomically under the communicator lock. */
    fun prepareCfwReplay(streamId: Int) {
        magic = streamId
        cfwRetries++
        cfwAckLenses = 0
        cfwRetryPending = false
        ackDeadlineAtMs = 0
        ackPayload = ByteArray(0)
    }

    fun setImageUpdatePosition(updateId: Int, messageNumber: Int, messageCount: Int) {
        imageUpdateId = updateId
        imageMessageNumber = messageNumber
        imageMessageCount = messageCount
    }
}
