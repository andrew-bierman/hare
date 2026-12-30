# kotlinx.serialization runtime rules
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.biermancollective.hare.core.**$$serializer { *; }
-keepclassmembers class com.biermancollective.hare.core.** {
    *** Companion;
}
-keepclasseswithmembers class com.biermancollective.hare.core.** {
    kotlinx.serialization.KSerializer serializer(...);
}
