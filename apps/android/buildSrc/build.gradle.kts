// The app's build logic: the third-party licence notices (#44). Its tests: ./gradlew :buildSrc:test.
plugins {
    // Kotlin, at the version Gradle runs: build logic, with no plugin of its own.
    `embedded-kotlin`
}

dependencies {
    implementation(gradleApi())
    testImplementation(libs.junit)
}
