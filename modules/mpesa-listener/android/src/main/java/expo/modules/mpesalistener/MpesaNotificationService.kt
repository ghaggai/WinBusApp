package expo.modules.mpesalistener

import android.app.Notification
import android.os.Bundle
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Reads two kinds of notification and drops every other one unread:
 *  - payment notices from the M-Pesa Business app
 *  - texts from the sender "MPESA" shown by the phone's default SMS app
 *  - notices from the personal M-PESA apps, parsed as strictly as texts
 * No SMS permission is needed.
 */
class MpesaNotificationService : NotificationListenerService() {

  override fun onListenerConnected() {
    // Pick up payments that arrived while Android had the service stopped.
    try {
      activeNotifications?.forEach(::capture)
    } catch (e: Exception) {
      // Some phones throw here just after boot; new notifications still arrive.
    }
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn != null) capture(sbn)
  }

  private fun capture(sbn: StatusBarNotification) {
    val smsApp = sbn.packageName == Telephony.Sms.getDefaultSmsPackage(this)
    val source = when {
      sbn.packageName in BUSINESS_APPS -> "app"
      smsApp || sbn.packageName in PERSONAL_APPS -> "sms"
      else -> return
    }
    val notification = sbn.notification ?: return
    if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
    val extras = notification.extras ?: return
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
    if (smsApp) {
      // Anyone can name a group chat "MPESA".
      if (extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)) return
      val conversation = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim()
      if (!(conversation ?: title).equals(SMS_SENDER, ignoreCase = true)) return
    }
    for ((text, time) in messages(extras, sbn.postTime)) {
      // A personal-wallet app also announces private money, which carries none of these words.
      if (sbn.packageName in PERSONAL_APPS && !BUSINESS_WORDS.containsMatchIn("$title $text")) continue
      // Texts about money going out never say "received", so they are not even queued.
      // The Business app's wording is less certain, so anything about a payment is passed on.
      val wanted = if (source == "app") APP_WORDS.containsMatchIn("$title $text") else text.contains("received", ignoreCase = true)
      if (wanted) {
        MessageStore.add(this, source, title, text, time)
      }
    }
  }

  /** SMS apps may stack several texts in one notification; read each one. */
  private fun messages(extras: Bundle, postTime: Long): List<Pair<String, Long>> {
    @Suppress("DEPRECATION")
    val stacked = extras.getParcelableArray(Notification.EXTRA_MESSAGES)
      ?.mapNotNull { item ->
        val bundle = item as? Bundle ?: return@mapNotNull null
        val text = bundle.getCharSequence("text")?.toString() ?: return@mapNotNull null
        text to bundle.getLong("time", postTime)
      }
    if (!stacked.isNullOrEmpty()) return stacked
    val text = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
      ?: extras.getCharSequence(Notification.EXTRA_TEXT)
      ?: return emptyList()
    return listOf(text.toString() to postTime)
  }

  private companion object {
    val BUSINESS_APPS = setOf(
      "com.safaricom.mpesa.orgapp",
      "com.safaricom.mpesa.business",
      "com.safaricom.mpesabusiness"
    )
    val PERSONAL_APPS = setOf("com.safaricom.mpesa", "com.safaricom.mpesa.lifestyle")
    val BUSINESS_WORDS = Regex("\\btill\\b|lipa na|business|account balance|utility balance", RegexOption.IGNORE_CASE)
    val APP_WORDS = Regex("received|paid|payment", RegexOption.IGNORE_CASE)
    const val SMS_SENDER = "MPESA"
  }
}
