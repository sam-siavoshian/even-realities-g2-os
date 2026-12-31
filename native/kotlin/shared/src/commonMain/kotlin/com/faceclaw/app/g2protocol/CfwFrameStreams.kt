package com.faceclaw.app

/**
 * Packs one frame's ordered CFW commands into as few 0xf0 streams as replay allows.
 *
 * The firmware's record parser (g2flash/patches/message_transport.c, cfw_message_process) accepts
 * any number of records per stream and ACKs each by its ordinal. A stream takes one window slot,
 * so a frame's commands no longer wait for each other's ACK round trips.
 */
object CfwFrameStreams {
    /**
     * Decoded bytes after which a stream is closed. A lost packet replays its whole stream, so a
     * bulk upload is split into several; an ordinary frame stays far below this.
     */
    const val MAX_STREAM_BYTES = 32 * 1024

    /** Shows the screen buffer instead of a list; precedes every eviction. */
    internal val DETACH_ROOT = DrawProtocol.root(DrawProtocol.SCREEN)

    /** Concatenating the result gives [commands] back, in order. */
    fun split(commands: List<ByteArray>): List<List<ByteArray>> {
        val streams = ArrayList<List<ByteArray>>()
        var current = ArrayList<ByteArray>()
        var bytes = 0
        for (command in commands) {
            // An eviction lets later commands reuse its IDs. Replaying a stream that used those
            // IDs before the eviction would then draw from the wrong resource, so an eviction
            // starts a stream; only other evictions and what names no resource may come first.
            val unsafeEviction = isEviction(command) &&
                current.any { !isEviction(it) && !CfwMessageWindow.replaysSafelyAfterEviction(it) }
            if (current.isNotEmpty() && (unsafeEviction || bytes + command.size > MAX_STREAM_BYTES)) {
                streams.add(current)
                current = ArrayList()
                bytes = 0
            }
            current.add(command)
            bytes += command.size
        }
        if (current.isNotEmpty()) streams.add(current)
        return streams
    }

    fun isEviction(command: ByteArray): Boolean = command.firstOrNull()?.toInt() == ResourceCacheState.EVICT_MODE
}
