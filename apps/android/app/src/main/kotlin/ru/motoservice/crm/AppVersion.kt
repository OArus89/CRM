package ru.motoservice.crm

/**
 * Release versions and Android version codes (docs/release-process.md §4).
 *
 * The Gradle build computes the same code for the APK; [AppVersionTest] checks
 * that the two agree.
 */
object AppVersion {
    const val DEV_VERSION_CODE = 1

    private const val MAJOR_WEIGHT = 10_000_000
    private const val MINOR_WEIGHT = 100_000
    private const val PATCH_WEIGHT = 1_000
    private const val STABLE_SUFFIX = 999
    private val majorRange = 0..209
    private val minorOrPatchRange = 0..99
    private val canaryRange = 1..998
    private val versionPattern = Regex("""(\d+\.\d+\.\d+)(?:-canary\.(\d+))?""")

    /**
     * major·10⁷ + minor·10⁵ + patch·10³ + (canary ? N : 999). A stable release
     * sorts after all of its canaries. Anything else, such as "0.0.0-dev", is a
     * development build with code [DEV_VERSION_CODE].
     */
    fun versionCodeOf(versionName: String): Int {
        val match = versionPattern.matchEntire(versionName) ?: return DEV_VERSION_CODE
        val (core, canary) = match.destructured
        val (major, minor, patch) = core.split('.')
        val suffix = if (canary.isEmpty()) STABLE_SUFFIX else numberIn(canaryRange, canary, versionName)
        return numberIn(majorRange, major, versionName) * MAJOR_WEIGHT +
            numberIn(minorOrPatchRange, minor, versionName) * MINOR_WEIGHT +
            numberIn(minorOrPatchRange, patch, versionName) * PATCH_WEIGHT +
            suffix
    }

    private fun numberIn(
        range: IntRange,
        digits: String,
        versionName: String,
    ): Int {
        val number = digits.toIntOrNull()
        require(number != null && number in range) { "Version out of range: $versionName" }
        return number
    }
}
