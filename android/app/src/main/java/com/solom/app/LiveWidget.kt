package com.solom.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.webkit.CookieManager
import android.widget.RemoteViews
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

// Home-screen widget: solar power now and today's kWh. Android refreshes widgets about every 30
// minutes at most; it also refreshes whenever Solom is closed. It uses the app's own sign-in, so the
// passcode has to have been entered in the app once.
class LiveWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        val done = goAsync()
        Thread { try { update(ctx.applicationContext) } finally { done.finish() } }.start()
    }

    companion object {
        fun refresh(ctx: Context) {
            val app = ctx.applicationContext
            if (ids(app).isEmpty()) return
            Thread { update(app) }.start()
        }

        private fun ids(ctx: Context) =
            AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, LiveWidget::class.java))

        private fun update(ctx: Context) {
            val ids = ids(ctx)
            if (ids.isEmpty()) return
            val prefs = ctx.getSharedPreferences("widget", Context.MODE_PRIVATE)
            var note: String? = null
            try {
                val url = MainActivity.HOME + "api/live"
                val c = URL(url).openConnection() as HttpURLConnection
                c.connectTimeout = 8000; c.readTimeout = 8000
                CookieManager.getInstance().getCookie(url)?.let { c.setRequestProperty("Cookie", it) }
                c.setRequestProperty("User-Agent", "SolomApp/1 widget")
                when (c.responseCode) {
                    200 -> {
                        val j = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                        prefs.edit()
                            .putFloat("power", if (j.isNull("power")) -1f else j.getDouble("power").toFloat())
                            .putFloat("today", if (j.isNull("todayKwh")) -1f else j.getDouble("todayKwh").toFloat())
                            .putLong("at", if (j.isNull("lastUpdate")) System.currentTimeMillis() / 1000 else j.getLong("lastUpdate"))
                            .apply()
                    }
                    401 -> note = "Open Solom and enter the passcode"
                    else -> note = "Couldn't refresh"
                }
            } catch (_: Exception) {
                note = "Offline"
            }
            val v = RemoteViews(ctx.packageName, R.layout.widget_live)
            val power = prefs.getFloat("power", -1f)
            val today = prefs.getFloat("today", -1f)
            val at = prefs.getLong("at", 0)
            v.setTextViewText(R.id.power, if (power >= 0) String.format(Locale.US, "%.2f", power / 1000) else "–")
            v.setTextViewText(R.id.today, if (today >= 0) String.format(Locale.US, "Today %.1f kWh", today) else "Today –")
            val clock = SimpleDateFormat("h:mm a", Locale.US).apply { timeZone = TimeZone.getTimeZone("Asia/Kolkata") }
            v.setTextViewText(R.id.updated, note ?: if (at > 0) "Updated ${clock.format(Date(at * 1000))}" else "")
            val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            v.setOnClickPendingIntent(R.id.root, open)
            AppWidgetManager.getInstance(ctx).updateAppWidget(ids, v)
        }
    }
}
