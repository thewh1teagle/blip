import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// A properties file outside the repository with storeFile, storePassword, keyAlias and keyPassword.
// Its path comes from -Pblip.signing=<path> or BLIP_SIGNING. Without it the release APK is unsigned.
val signing: Properties? = providers.gradleProperty("blip.signing")
    .orElse(providers.environmentVariable("BLIP_SIGNING"))
    .orNull
    ?.let { path -> Properties().apply { file(path).inputStream().use(::load) } }

android {
    namespace = "io.github.thewh1teagle.blip"
    compileSdk = 37
    buildToolsVersion = "36.1.0"

    defaultConfig {
        applicationId = "io.github.thewh1teagle.blip"
        minSdk = 31
        targetSdk = 37
        versionCode = 8
        versionName = "0.1.7"
    }
    androidResources {
        localeFilters += listOf("en", "iw", "es", "fr", "de", "ru", "ar")
    }
    signingConfigs {
        signing?.let { s ->
            create("release") {
                storeFile = file(s.getProperty("storeFile"))
                storePassword = s.getProperty("storePassword")
                keyAlias = s.getProperty("keyAlias")
                keyPassword = s.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // The QR scanner. It uses the camera directly and needs no Google Play services.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213") // android.jar only has stubs
}
