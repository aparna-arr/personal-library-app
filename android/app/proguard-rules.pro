# Called by name from the web app.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
