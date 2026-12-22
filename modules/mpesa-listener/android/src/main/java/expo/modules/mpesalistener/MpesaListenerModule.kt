package expo.modules.mpesalistener

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.service.notification.NotificationListenerService
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MpesaListenerModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext)

  private val service: ComponentName
    get() = ComponentName(context, MpesaNotificationService::class.java)

  private fun accessGranted(): Boolean {
    val enabled = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
    return enabled.split(":").any { ComponentName.unflattenFromString(it) == service }
  }

  private fun start(intent: Intent) {
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  override fun definition() = ModuleDefinition {
    Name("MpesaListener")

    Events("onMessage")

    OnCreate {
      MessageStore.onAdded = { sendEvent("onMessage", emptyMap<String, Any>()) }
    }

    OnDestroy {
      MessageStore.onAdded = null
    }

    Function("isAccessGranted") {
      accessGranted()
    }

    /** Ask Android to restart the service if the phone's battery saver stopped it. */
    Function("reconnect") {
      if (accessGranted()) NotificationListenerService.requestRebind(service)
    }

    Function("openAccessSettings") {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          start(
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
              .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, service.flattenToString())
          )
        } else {
          start(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
      } catch (e: Exception) {
        start(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
      }
    }

    /** App info page, where "Allow restricted settings" lives for apps installed from an APK. */
    Function("openAppSettings") {
      start(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
    }

    Function("isBatteryUnrestricted") {
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isIgnoringBatteryOptimizations(context.packageName)
    }

    /** Ask to be left running when the phone is idle; fall back to the settings list. */
    Function("requestUnrestrictedBattery") {
      try {
        start(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", context.packageName, null)))
      } catch (e: Exception) {
        start(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
      }
    }

    AsyncFunction("getPending") {
      MessageStore.pending(context)
    }

    AsyncFunction("remove") { ids: List<String> ->
      MessageStore.remove(context, ids)
    }
  }
}
