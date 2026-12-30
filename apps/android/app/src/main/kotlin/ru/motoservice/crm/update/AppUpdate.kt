package ru.motoservice.crm.update

import ru.motoservice.crm.AppVersion
import ru.motoservice.crm.api.generated.Meta

/** The app a server offers phones (architecture §8, Clients), as its meta describes it. */
data class AppOffer(
    val versionName: String,
    val versionCode: Long,
    /** The APK's SHA-256 in lowercase hex: a download must match it. */
    val sha256: String,
)

/** What a server's meta means for the app installed on this phone. */
data class UpdateCheck(
    /** A newer app the server offers, or null. */
    val offer: AppOffer?,
    /** Whether the server works only with a newer app: the app then blocks work until it is updated. */
    val required: Boolean,
) {
    companion object {
        val NONE = UpdateCheck(offer = null, required = false)
    }
}

/**
 * Compares [meta] with the installed app's [installedVersionCode].
 *
 * - The server offers an app only with its version name and SHA-256, which every server that
 *   serves one sends; without them there is nothing the download could be checked against.
 * - The development build counts as current, so it can talk to any server. Android wouldn't
 *   install a release over it anyway: the release carries another signing key.
 */
fun updateCheck(
    meta: Meta,
    installedVersionCode: Long,
): UpdateCheck {
    if (installedVersionCode == AppVersion.DEV_VERSION_CODE.toLong()) return UpdateCheck.NONE
    val code = meta.latestAppVersionCode ?: 0
    val name = meta.latestAppVersionName
    val sha256 = meta.latestAppSha256
    val offer = if (name == null || sha256 == null || code <= installedVersionCode) null else AppOffer(name, code, sha256)
    return UpdateCheck(offer, required = meta.minAppVersionCode > installedVersionCode)
}
