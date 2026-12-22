package com.ferratalabs.jarvis

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Handler
import android.os.HandlerThread

/**
 * Pictures of the screen on Android 10, which has no Accessibility screenshot: screen capture through MediaProjection,
 * with the person's consent, while a Jarvis session runs. Android blanks screens an app marks private, so a picture that
 * comes back black is treated as a private screen and nothing from it is sent.
 */
@SuppressLint("StaticFieldLeak")
object Projection {
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var thread: HandlerThread? = null

    val active get() = projection != null

    fun start(context: Context, p: MediaProjection) {
        stop()
        val dm = context.resources.displayMetrics
        val t = HandlerThread("jarvis-capture").also { it.start() }
        val r = ImageReader.newInstance(dm.widthPixels, dm.heightPixels, PixelFormat.RGBA_8888, 2)
        p.registerCallback(object : MediaProjection.Callback() { override fun onStop() { stop() } }, Handler(t.looper))
        display = p.createVirtualDisplay("jarvis", dm.widthPixels, dm.heightPixels, dm.densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, Handler(t.looper))
        projection = p; reader = r; thread = t
    }

    fun stop() {
        display?.release(); display = null
        reader?.close(); reader = null
        val p = projection; projection = null
        try { p?.stop() } catch (_: Exception) {}
        thread?.quitSafely(); thread = null
    }

    fun capture(): JarvisService.Shot {
        val r = reader ?: return JarvisService.Shot.Failed("screen capture is not on; start a session from Jarvis to allow it")
        val image = r.acquireLatestImage() ?: return JarvisService.Shot.Failed("no new picture yet")
        try {
            val plane = image.planes[0]
            val rowPad = plane.rowStride - plane.pixelStride * image.width
            val bmp = Bitmap.createBitmap(image.width + rowPad / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
            bmp.copyPixelsFromBuffer(plane.buffer)
            val cropped = Bitmap.createBitmap(bmp, 0, 0, image.width, image.height)
            if (cropped !== bmp) bmp.recycle()
            if (allBlack(cropped)) { cropped.recycle(); return JarvisService.Shot.Secure }
            return JarvisService.Shot.Ok(cropped)
        } finally {
            image.close()
        }
    }

    private fun allBlack(b: Bitmap): Boolean {
        val stepX = maxOf(1, b.width / 24); val stepY = maxOf(1, b.height / 48)
        var y = 0
        while (y < b.height) {
            var x = 0
            while (x < b.width) { if (b.getPixel(x, y) and 0xFFFFFF != 0) return false; x += stepX }
            y += stepY
        }
        return true
    }
}
