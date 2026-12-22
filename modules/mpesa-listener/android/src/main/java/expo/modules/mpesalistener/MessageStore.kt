package expo.modules.mpesalistener

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * A small holding queue between the notification service (which may run while the
 * app is closed) and the app, which moves each message into its SQLite database.
 */
object MessageStore {
  private const val PREFS = "mpesa_listener"
  private const val KEY = "pending"
  private const val LIMIT = 1000

  /** Set while the app is running, so it can react at once. */
  @Volatile var onAdded: (() -> Unit)? = null

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun read(context: Context): MutableList<JSONObject> {
    val array = try {
      JSONArray(prefs(context).getString(KEY, null) ?: "[]")
    } catch (e: Exception) {
      JSONArray()
    }
    return MutableList(array.length()) { array.getJSONObject(it) }
  }

  private fun write(context: Context, items: List<JSONObject>) {
    prefs(context).edit().putString(KEY, JSONArray(items).toString()).commit()
  }

  fun add(context: Context, source: String, title: String, text: String, postedAt: Long) {
    val id = MessageDigest.getInstance("SHA-256")
      .digest("$source\n$text".toByteArray())
      .joinToString("") { "%02x".format(it) }
    synchronized(this) {
      val items = read(context)
      if (items.any { it.optString("id") == id }) return
      items.add(
        JSONObject().put("id", id).put("source", source).put("title", title)
          .put("text", text).put("postedAt", postedAt)
      )
      write(context, items.takeLast(LIMIT))
    }
    onAdded?.invoke()
  }

  @Synchronized
  fun pending(context: Context): List<Map<String, Any>> = read(context).map {
    mapOf(
      "id" to it.optString("id"),
      "source" to it.optString("source"),
      "title" to it.optString("title"),
      "text" to it.optString("text"),
      "postedAt" to it.optLong("postedAt").toDouble()
    )
  }

  @Synchronized
  fun remove(context: Context, ids: List<String>) {
    write(context, read(context).filterNot { it.optString("id") in ids })
  }
}
