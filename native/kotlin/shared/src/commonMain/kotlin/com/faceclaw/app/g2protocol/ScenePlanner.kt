package com.faceclaw.app

import kotlin.jvm.JvmOverloads

/**
 * The delta base contains only app pixels, except in frames that bake shell content (see [plan]).
 * Shell resources are composed at presentation.
 */
class ScenePlanner(private val cache: ResourceCacheState) {
    /** [bakedLayers] and [bakedSelections] say what a frame over the resource budget baked into its pixels. */
    class Plan(val commands: List<ByteArray>, val nextFid: Int, val bakedLayers: Int = 0, val bakedSelections: Boolean = false)
    // Every shell surface still on the glasses, shown or not; the last one shown comes last.
    private val owned = LinkedHashMap<String, CachedResource>()
    private val pixels = HashMap<String, ByteArray>()
    private var previous: ByteArray? = null
    private var screenWidth = 0
    private var screenHeight = 0
    private var epoch = -1
    private var root = -1

    /**
     * When the shell's surfaces and retained drawings don't all fit the resource budget, the frame
     * bakes the bottom of the scene into its screen pixels until the rest fits: first the scene's
     * own retained drawings, then layers from the bottom (the chrome) up, so the top overlay stays
     * a live surface longest. A frame that can't be planned even fully flattened throws, leaving
     * the cache and this planner as they were.
     */
    @JvmOverloads
    fun plan(screen: ByteArray, width: Int, height: Int, draws: Array<SurfaceCompositor.ScreenDraw>?, scene: ShellScene, firstId: Int, textures: Boolean = true, incremental: Boolean = true, multiRect: Boolean = true, maxRects: Int = 6): Plan {
        require(width in 1..640 && height in 1..480)
        if (epoch != cache.generation) { previous = null; pixels.clear(); root = -1; epoch = cache.generation }
        require(screen.size == ((width + 1) / 2) * height)
        if (width != screenWidth || height != screenHeight) previous = null
        screenWidth = width; screenHeight = height
        val rollback = cache.checkpoint()
        try {
            planScene(screen, width, height, draws, scene, firstId, textures, incremental, multiRect, maxRects)?.let { return it }
            for (layerCount in 0..scene.layers.size) {
                if (layerCount == 0 && scene.selections.isEmpty()) continue
                rollback()
                val kept = ShellScene(scene.layers.drop(layerCount), screenDepth = scene.screenDepth)
                planScene(screen, width, height, draws, kept, firstId, textures, incremental, multiRect, maxRects) {
                    scene.flatten(screen, width, height, layerCount)
                }?.let { return Plan(it.commands, it.nextFid, layerCount, scene.selections.isNotEmpty()) }
            }
            error("Shell scene exceeds the resource budget even fully flattened")
        } catch (t: Throwable) {
            rollback()
            throw t
        }
    }

    /**
     * One attempt at [plan], or null if [scene] doesn't fit the budget. [baked] supplies the
     * screen pixels once the shell fits. Planner state changes only when the attempt succeeds.
     */
    private fun planScene(screen: ByteArray, width: Int, height: Int, draws: Array<SurfaceCompositor.ScreenDraw>?, scene: ShellScene, firstId: Int, textures: Boolean, incremental: Boolean, multiRect: Boolean, maxRects: Int, baked: (() -> ByteArray)? = null): Plan? {
        val commands = ArrayList<ByteArray>()
        fun size(layer: ShellScene.Layer) = ":${layer.width}x${layer.height}"
        val keys = scene.layers.map { "shell:${it.key}${size(it)}" }
        val spare = owned.keys.filterTo(ArrayList()) { it !in keys && cache.resourceId(owned.getValue(it)) >= 0 }
        // Where each layer's surface comes from. A layer that is new, such as a menu opened again,
        // takes over one of its size that is no longer shown: most of its pixels are there already.
        val sources = scene.layers.mapIndexed { i, layer ->
            if (keys[i] in owned) keys[i]
            else spare.lastOrNull { it.endsWith(size(layer)) }?.also { spare.remove(it) } ?: keys[i]
        }
        val surfaces = scene.layers.mapIndexed { i, layer ->
            owned[sources[i]] ?: CachedResource(DrawProtocol.rawImage(layer.width, layer.height), keys[i])
        }
        val selectedResources = scene.retainedResources
        cache.pin(surfaces + selectedResources)
        val absent = surfaces.map { cache.resourceId(it) < 0 }
        val prepared = cache.prepare(surfaces + selectedResources)
        if (prepared.any { it < 0 }) return null
        val ids = prepared.copyOfRange(0, surfaces.size)
        val selectedIds = prepared.copyOfRange(surfaces.size, prepared.size)
        val frame = baked?.invoke() ?: screen
        commands.addAll(cache.drainCommands(3600))
        val rootCalls = scene.calls(width, height, ids, selectedIds)
        for ((i, layer) in scene.layers.withIndex()) {
            val old = if (absent[i]) null else pixels[sources[i]]
            commands.addAll(DrawProtocol.messages(pixelCalls(old, layer.packed, layer.width, layer.height, ids[i])))
        }
        val base = if (incremental) previous else null
        val texture = if (textures) TexturePlanner.plan(base, frame, width, height, draws, cache, firstId, multiRect, maxRects) else null
        if (texture != null) {
            commands.addAll(texture.resourceCommands)
            commands.addAll(DrawProtocol.messages(DrawProtocol.fromOptimized(texture.payload, width, height)))
        } else commands.addAll(DrawProtocol.messages(pixelCalls(base, frame, width, height, null)))
        val list = CachedResource(DrawProtocol.displayList(rootCalls))
        val rootId = cache.prepare(listOf(list))[0]
        if (rootId < 0) return null
        commands.addAll(cache.drainCommands(3600))
        cache.pin(surfaces + selectedResources + list)
        val evicted = commands.any { it[0].toInt() == ResourceCacheState.EVICT_MODE }
        if (evicted) commands.add(0, DrawProtocol.root(DrawProtocol.SCREEN))
        if (root != rootId || evicted) commands.add(DrawProtocol.root(rootId))
        commands.add(byteArrayOf(DrawProtocol.PRESENT.toByte()))
        for (key in sources) { owned.remove(key); pixels.remove(key) }
        for ((i, key) in keys.withIndex()) { owned[key] = surfaces[i]; pixels[key] = scene.layers[i].packed }
        owned.values.removeAll { cache.resourceId(it) < 0 }; pixels.keys.retainAll(owned.keys)
        root = rootId; previous = frame.copyOf()
        return Plan(commands, texture?.nextFid ?: firstId)
    }

    /**
     * The uploads [plan] would need to show this frame next, without drawing any of it: what is on
     * the screen, and what the next [plan] starts from, stay as they are. Empty when the glasses
     * already hold everything, before the first frame, and for a scene with shell content.
     */
    fun preload(screen: ByteArray, width: Int, height: Int, draws: Array<SurfaceCompositor.ScreenDraw>?, scene: ShellScene, maxRects: Int = 6): List<ByteArray> {
        if (epoch != cache.generation || root < 0 || width != screenWidth || height != screenHeight) return emptyList()
        if (scene.layers.isNotEmpty() || scene.selections.isNotEmpty()) return emptyList()
        val rollback = cache.checkpoint()
        try {
            val commands = ArrayList<ByteArray>()
            TexturePlanner.plan(previous, screen, width, height, draws, cache, 1, true, maxRects)
                ?.let { commands.addAll(it.resourceCommands) }
            cache.prepare(listOf(CachedResource(DrawProtocol.displayList(scene.calls(width, height, IntArray(0), IntArray(0))))))
            commands.addAll(cache.drainCommands(3600))
            // The current root is pinned, so it survives, but every eviction needs it detached.
            if (commands.any { CfwFrameStreams.isEviction(it) }) {
                commands.add(0, CfwFrameStreams.DETACH_ROOT)
                commands.add(DrawProtocol.root(root))
            }
            return commands
        } catch (t: Throwable) {
            rollback()
            throw t
        }
    }

    private fun pixelCalls(old: ByteArray?, next: ByteArray, width: Int, height: Int, target: Int?): List<ByteArray> {
        val stride = (width + 1) / 2
        if (old != null && old.contentEquals(next)) return emptyList()
        val calls = ArrayList<ByteArray>()
        for (top in 0 until height step 32) {
            val rows = minOf(32, height - top)
            if (old != null && sameBytes(old, next, top * stride, (top + rows) * stride)) continue
            var left = width; var right = -1
            for (y in top until top + rows) for (x in 0 until width) {
                val p = y * stride + x / 2; val shift = if (x % 2 == 0) 4 else 0
                if (old == null || (((old[p].toInt() xor next[p].toInt()) ushr shift) and 15) != 0) { left = minOf(left, x); right = maxOf(right, x) }
            }
            if (right < left) continue
            if (width % 4 == 0 && rows % 2 == 0) { left = left / 4 * 4; right = minOf(width, ((right + 4) / 4) * 4) - 1 }
            calls.add(DrawProtocol.bbox(next, stride, left, top, right - left + 1, rows, target))
        }
        return calls
    }
    private fun sameBytes(a: ByteArray, b: ByteArray, from: Int, to: Int): Boolean {
        var i = from
        while (i < to) {
            if (a[i] != b[i]) return false
            i++
        }
        return true
    }
}
