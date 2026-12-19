plugins {
 id("com.android.application")
 id("org.jetbrains.kotlin.android")
 id("org.jetbrains.kotlin.plugin.compose")
}
if (file("google-services.json").exists()) {
 apply(plugin = "com.google.gms.google-services")
}
android {
 namespace = "com.melyqra.smartpremises"
 compileSdk = 36
 defaultConfig {
  applicationId = "com.melyqra.smartpremises"
  minSdk = 26
  targetSdk = 36
  versionCode = 1
  versionName = "1.0.0"
  buildConfigField("String", "SUPABASE_URL", "\"https://eoxwfqzildmtqfnkchwl.supabase.co\"")
  buildConfigField("String", "SUPABASE_PUBLISHABLE_KEY", "\"sb_publishable_k4mpWLFtIzuJIgyVO3KVrA_WMqNWIi-\"")
  buildConfigField("String", "API_BASE_URL", "\"${project.findProperty("GUARD_API_BASE_URL") ?: ""}\"")
 }
 buildFeatures { compose = true; buildConfig = true }
 compileOptions {
  sourceCompatibility = JavaVersion.VERSION_17
  targetCompatibility = JavaVersion.VERSION_17
 }
 kotlinOptions { jvmTarget = "17" }
}
dependencies {
 implementation(platform("androidx.compose:compose-bom:2025.10.00"))
 implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
 implementation("com.google.firebase:firebase-messaging")
 implementation("androidx.activity:activity-compose:1.11.0")
 implementation("androidx.fragment:fragment-ktx:1.8.9")
 implementation("androidx.compose.ui:ui")
 implementation("androidx.compose.ui:ui-tooling-preview")
 implementation("androidx.compose.material3:material3")
 implementation("androidx.compose.material:material-icons-extended")
 implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
 implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
 implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
 implementation("androidx.core:core-ktx:1.17.0")
 implementation("androidx.work:work-runtime-ktx:2.10.1")
 implementation("com.squareup.retrofit2:retrofit:3.0.0")
 implementation("com.squareup.retrofit2:converter-gson:3.0.0")
 implementation("com.squareup.okhttp3:okhttp:5.2.1")
 implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
 testImplementation("junit:junit:4.13.2")
 debugImplementation("androidx.compose.ui:ui-tooling")
}
