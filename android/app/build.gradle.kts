plugins {
    id("com.android.application")
}

// Version code = minutes since the epoch of the checked-out commit, so a newer commit always installs over an older one.
val commitMinutes = providers.exec {
    workingDir = rootDir
    commandLine("git", "log", "-1", "--format=%ct")
}.standardOutput.asText.map { (it.trim().toLong() / 60).toInt() }
val commitShort = providers.exec {
    workingDir = rootDir
    commandLine("git", "rev-parse", "--short=7", "HEAD")
}.standardOutput.asText.map { it.trim() }

android {
    namespace = "app.library.books"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.library.books"
        minSdk = 26
        targetSdk = 36
        versionCode = commitMinutes.get()
        versionName = "0.1-${commitShort.get()}"
    }

    // The web app, built by `npm run build:android`.
    sourceSets.getByName("main").assets.directories.add("../../dist-android")

    // tools/build-apk.sh passes the key. Without it, only debug builds are possible.
    val key = providers.environmentVariable("LIBRARY_KEYSTORE").orNull
    signingConfigs {
        if (key != null) create("release") {
            storeFile = file(key)
            storePassword = "android"
            keyAlias = "library"
            keyPassword = "android"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.0")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.14.0")
}
