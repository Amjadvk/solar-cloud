import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The signing key and its passwords live outside the code: keystore.properties next to this folder
// (never share it, never lose it: Android only installs updates signed with the same key).
val keys = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.solom.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.solom.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "HOME", "\"https://solar-cloud.amjadk.workers.dev/\"")
    }
    buildFeatures { buildConfig = true }

    signingConfigs {
        create("release") {
            if (keys.isNotEmpty()) {
                storeFile = rootProject.file(keys.getProperty("storeFile"))
                storePassword = keys.getProperty("storePassword")
                keyAlias = keys.getProperty("keyAlias")
                keyPassword = keys.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        // Debug builds open the local preview (npx wrangler dev) from the emulator, with test data
        debug {
            applicationIdSuffix = ".debug"
            buildConfigField("String", "HOME", "\"http://10.0.2.2:8787/\"")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
