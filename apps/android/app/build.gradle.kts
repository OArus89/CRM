plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ktlint)
    alias(libs.plugins.detekt)
}

// CI passes the release version (-PappVersion=1.4.0-canary.7); local builds are development builds.
val devVersionName = "0.0.0-dev"
val appVersion: String = providers.gradleProperty("appVersion").getOrElse(devVersionName)

android {
    // Provisional application ID: it must be final before the first install
    // outside our own test phones (architecture §19, O13).
    namespace = "ru.motoservice.crm"
    compileSdk = 37
    // Compose 1.13 needs API 37.1 or later to compile against.
    compileSdkMinor = 2

    defaultConfig {
        applicationId = "ru.motoservice.crm"
        minSdk = 26
        targetSdk = 37
        versionName = appVersion
        versionCode = versionCodeOf(appVersion)
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
        checkDependencies = true
        // UI text lives only in res/values/strings.xml (CLAUDE.md, Language rules).
        error += "HardcodedText"
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    debugImplementation(libs.androidx.compose.ui.tooling)

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
}

// `pnpm api:generate` writes the API client (architecture §13): its style is the generator's.
val generatedApiClient = "**/ru/motoservice/crm/api/generated/**"

ktlint {
    filter {
        exclude(generatedApiClient)
    }
}

detekt {
    buildUponDefaultConfig = true
    config.setFrom(rootProject.file("config/detekt/detekt.yml"))
}

tasks.withType<io.gitlab.arturbosch.detekt.Detekt>().configureEach {
    exclude(generatedApiClient)
}

/**
 * docs/release-process.md §4: major·10⁷ + minor·10⁵ + patch·10³ + (canary ? N : 999),
 * and 1 for the development build. Any other appVersion must be X.Y.Z or X.Y.Z-canary.N,
 * so a malformed value fails the build instead of shipping version code 1. AppVersion.kt
 * implements the same rules, and its unit test checks that the two agree.
 */
fun versionCodeOf(version: String): Int {
    if (version == devVersionName) return 1
    val match =
        Regex("""(\d+\.\d+\.\d+)(?:-canary\.(\d+))?""").matchEntire(version)
            ?: throw GradleException("appVersion must be X.Y.Z or X.Y.Z-canary.N, not \"$version\"")
    val (core, canary) = match.destructured
    val (major, minor, patch) = core.split('.')

    fun numberIn(
        range: IntRange,
        digits: String,
    ): Int = digits.toIntOrNull()?.takeIf { it in range } ?: throw GradleException("Version out of range: $version")

    val suffix = if (canary.isEmpty()) 999 else numberIn(1..998, canary)
    return numberIn(0..209, major) * 10_000_000 + numberIn(0..99, minor) * 100_000 + numberIn(0..99, patch) * 1_000 + suffix
}
