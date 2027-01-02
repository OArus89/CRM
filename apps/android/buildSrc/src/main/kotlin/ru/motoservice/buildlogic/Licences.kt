package ru.motoservice.buildlogic

/**
 * A licence the app's libraries are under, as their POMs name it, and what the notices must carry
 * for it (apps/android/licences/README.md).
 */
enum class Licence(
    val title: String,
    val texts: Texts,
    /** Where Google publishes its terms, for a POM that names them without an address. */
    val address: String? = null,
) {
    APACHE_2_0("Apache License 2.0", Texts.SHARED),
    MIT("MIT License", Texts.OWN),
    BSD_3_CLAUSE("BSD 3-Clause License", Texts.OWN),
    ANDROID_SDK("Android Software Development Kit License", Texts.TERMS, "https://developer.android.com/studio/terms"),
    ML_KIT("ML Kit Terms of Service", Texts.TERMS, "https://developers.google.com/ml-kit/terms"),
    ;

    enum class Texts {
        /** One copy of the text serves every library under it: the notices end with it. */
        SHARED,

        /** The text names the library's copyright holders, so only its own copy will do. */
        OWN,

        /** Google's terms, which the notices name with the address the POM gives. */
        TERMS,
    }
}

/** A licence as a POM declares it: `<name>` and `<url>`, either of which may be missing. */
data class DeclaredLicence(
    val name: String?,
    val url: String?,
)

/**
 * The licence [declared] means: the one its address names, or else the one its name does. Null for
 * a licence this build doesn't know, which fails it.
 */
fun identify(declared: DeclaredLicence): Licence? =
    declared.url?.let { LICENCES_BY_URL[normalUrl(it)] } ?: declared.name?.let { LICENCES_BY_NAME[normalName(it)] }

/**
 * Whether [text] is a copy of [licence]'s own text, rather than a mention of it: the sentence of its
 * terms no other licence has. False for the licences without a text of their own (not [Licence.Texts.OWN]).
 */
fun isTextOf(
    licence: Licence,
    text: String,
): Boolean {
    val words = normalName(text)
    return when (licence) {
        Licence.MIT -> "permission is hereby granted, free of charge, to any person obtaining a copy" in words
        Licence.BSD_3_CLAUSE -> "redistribution and use in source and binary forms" in words && "neither the name" in words
        else -> false
    }
}

private val LICENCES_BY_URL: Map<String, Licence> =
    mapOf(
        "apache.org/licenses/license-2.0" to Licence.APACHE_2_0,
        "opensource.org/licenses/apache-2.0" to Licence.APACHE_2_0,
        "opensource.org/license/apache-2-0" to Licence.APACHE_2_0,
        "spdx.org/licenses/apache-2.0" to Licence.APACHE_2_0,
        "opensource.org/licenses/mit" to Licence.MIT,
        "opensource.org/license/mit" to Licence.MIT,
        "spdx.org/licenses/mit" to Licence.MIT,
        "opensource.org/licenses/bsd-3-clause" to Licence.BSD_3_CLAUSE,
        "opensource.org/license/bsd-3-clause" to Licence.BSD_3_CLAUSE,
        "spdx.org/licenses/bsd-3-clause" to Licence.BSD_3_CLAUSE,
        "developer.android.com/studio/terms" to Licence.ANDROID_SDK,
        "developers.google.com/ml-kit/terms" to Licence.ML_KIT,
    )

private val LICENCES_BY_NAME: Map<String, Licence> =
    mapOf(
        "apache-2.0" to Licence.APACHE_2_0,
        "apache 2.0" to Licence.APACHE_2_0,
        "apache license 2.0" to Licence.APACHE_2_0,
        "apache license, version 2.0" to Licence.APACHE_2_0,
        "the apache license, version 2.0" to Licence.APACHE_2_0,
        "the apache software license, version 2.0" to Licence.APACHE_2_0,
        "mit" to Licence.MIT,
        "mit license" to Licence.MIT,
        "the mit license" to Licence.MIT,
        "bsd-3-clause" to Licence.BSD_3_CLAUSE,
        "the 3-clause bsd license" to Licence.BSD_3_CLAUSE,
        "android software development kit license" to Licence.ANDROID_SDK,
        "ml kit terms of service" to Licence.ML_KIT,
    )

/** An address without its scheme, www., file ending, query or trailing slash, in lower case. */
private fun normalUrl(url: String): String =
    url
        .trim()
        .lowercase()
        .substringBefore('?')
        .substringBefore('#')
        .removePrefix("http://")
        .removePrefix("https://")
        .removePrefix("www.")
        .removeSuffix("/")
        .replace(Regex("""\.(?:txt|html?|php)$"""), "")

/** A name, or a text, in lower case, with every run of white space as one space. */
internal fun normalName(name: String): String = name.trim().lowercase().replace(Regex("""\s+"""), " ")
