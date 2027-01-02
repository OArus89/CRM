# Licence texts for the app's libraries

The app ships the licence texts of every library it is built with (#44). For each variant, the Gradle task `ThirdPartyNotices` (in `buildSrc`, registered in `app/build.gradle.kts`) writes them into `THIRD-PARTY-NOTICES.txt` in the APK's assets, which the app's «О программе» shows. For each library of the variant's runtime classpath, it takes:
- **its licences**, as its POM declares them, or as the nearest parent POM that declares any does;
- **its own texts**, the licence and notice files in its AAR or JAR (`LICENSE`, `LICENCE`, `NOTICE` or `COPYING`, with any ending), and in the JARs an AAR holds, such as its `classes.jar`;
- **Google's notices** for the code Google bundles in its own libraries (`third_party_licenses.json` and `.txt`);
- **the texts this folder supplies** for it.

**The build fails** when a library:
- declares no licence, and neither do its parent POMs;
- declares a licence the task doesn't know;
- is under a licence whose text names its copyright holders, such as MIT or BSD, with no copy of that text, neither its own nor one supplied here.

**The release build** also fails on a folder here that names none of its libraries, whose texts would otherwise go nowhere. A library's artifact can have a module name of its own: OkHttp's is `okhttp-android`, not `okhttp`, and the error names it. The debug build has more libraries, and some at other versions, so it takes the folders that match it and no more, and doesn't fail on a library under MIT or BSD without its text.

A library under the Apache License 2.0 that ships no copy of it points to `Apache-2.0.txt`, which ends the notices. Google's own terms, the ML Kit Terms of Service and the Android Software Development Kit License, are named with the address their POMs give.

**What is here:**
- **`Apache-2.0.txt`:** the Apache License 2.0, for the libraries under it that ship no copy, such as Kotlin, OkHttp and Guava. It is the text the AndroidX libraries ship, taken from `META-INF/androidx/core/core/LICENSE.txt` of `androidx.core:core` 1.20.0.
- **`androidx.camera/camera-core@1.7.0/libyuv-LICENSE.txt`:** libyuv's BSD-3-Clause licence.
  - camera-core's POM declares that licence beside Apache 2.0, for libyuv, which its native library is built with. camera-core's `build.gradle` names libyuv's `README.chromium` for it.
  - Its AAR holds only the Apache text.
  - The text is libyuv's licence as Google ships it with ML Kit: the `libyuv` entry of `third_party_licenses.txt` in `com.google.mlkit:barcode-scanning` 17.3.0.
- **`com.squareup.okhttp3/okhttp-android@5.5.1/`:** two data sets that OkHttp's POM, under Apache 2.0, doesn't declare, and its AAR has no notice for:
  - `PublicSuffixList-NOTICE.txt`: its `assets/PublicSuffixDatabase.list` is compiled from the Public Suffix List, under the Mozilla Public License 2.0. The notice gives the list's source, as MPL-2.0 §3.2 asks, and the MPL's own notice, as the list's header carries it.
  - `Unicode-LICENSE.txt`: its IDNA mapping table, in `okhttp3/internal/idn`, is generated from Unicode's `IdnaMappingTable.txt`. The Unicode License v3 asks for its notice to go along with copies. The text is https://www.unicode.org/license.txt as Unicode served it on 2027-01-02.
- **`com.google.guava/guava@33.3.1-android/PublicSuffixList-NOTICE.txt`:** the same notice for the copy of the Public Suffix List that Guava compiles into `com/google/thirdparty/publicsuffix`.

**What the build can't see:** code or data that a library holds without declaring it, such as libyuv in camera-core and the data sets above, which a review of the app's AARs and JARs found. When a library joins the app, or brings native libraries (`jni/`) or assets, check what they hold.

**After an upgrade:** a folder `<group>/<module>@<version>` counts only for that version, and the build fails once the library is at another. Check the new version's licences, then rename the folder with `git mv`, and change the text if the new version's differs.
