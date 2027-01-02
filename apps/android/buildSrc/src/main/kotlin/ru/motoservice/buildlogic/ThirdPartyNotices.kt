package ru.motoservice.buildlogic

import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Project
import org.gradle.api.artifacts.Configuration
import org.gradle.api.artifacts.component.ModuleComponentIdentifier
import org.gradle.api.artifacts.dsl.DependencyHandler
import org.gradle.api.artifacts.result.ResolvedArtifactResult
import org.gradle.api.artifacts.result.ResolvedComponentResult
import org.gradle.api.artifacts.result.ResolvedDependencyResult
import org.gradle.api.artifacts.result.UnresolvedArtifactResult
import org.gradle.api.artifacts.result.UnresolvedComponentResult
import org.gradle.api.file.Directory
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.api.tasks.TaskProvider
import org.gradle.maven.MavenModule
import org.gradle.maven.MavenPomArtifact
import java.io.File

/**
 * Writes [NOTICES_FILE] for a variant of the app: every library it is built with, with its licences
 * and the texts that go along with them (#44, apps/android/licences/README.md).
 */
@CacheableTask
abstract class ThirdPartyNotices : DefaultTask() {
    /** The `group:module:version` of each artifact of the variant's runtime classpath, as in [artifactFiles]. */
    @get:Input
    abstract val artifactCoordinates: ListProperty<String>

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val artifactFiles: ListProperty<File>

    /**
     * The POMs of the classpath's modules, and of their parents. Not an input: [artifactCoordinates]
     * names them, and a repository never changes a module it has published. An input's value is
     * computed while Gradle builds the task graph, to find the tasks it comes from, and computing
     * this one resolves the classpath: AGP reports that as resolution at configuration time. With
     * the configuration cache on, it is computed as the cache entry is stored, once the graph is done.
     */
    @get:Internal
    abstract val pomFiles: ListProperty<File>

    /**
     * Whether the variant ships: its notices must then be complete, and each folder of
     * [suppliedTexts] for one of its libraries (see [libraries] and [noticesText]).
     */
    @get:Input
    abstract val ships: Property<Boolean>

    /** apps/android/licences. */
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val suppliedTexts: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun write() {
        val poms = pomFiles.get().map { parsePom(it.readBytes()) }.associateBy { it.coordinates }
        val supplied = suppliedTexts.get().asFile
        val libraries = libraries(artifactCoordinates.get().zip(artifactFiles.get()), poms, supplied, ships.get())
        val text = noticesText(libraries, supplied.resolve(APACHE_TEXT).readText(), ships.get())
        outputDirectory.get().file(NOTICES_FILE).asFile.writeText(text)
    }
}

/**
 * Registers [ThirdPartyNotices] as [name], for the variant whose runtime classpath is [runtime], with
 * the texts [supplied] has. When the variant [ships], its notices must be complete, and each text
 * [supplied] has for one of its libraries.
 * The caller adds its output to the variant's assets.
 */
fun Project.registerThirdPartyNotices(
    name: String,
    runtime: Configuration,
    supplied: Directory,
    ships: Boolean,
): TaskProvider<ThirdPartyNotices> {
    val artifacts = runtime.incoming.artifacts.resolvedArtifacts
    val handler = dependencies
    return tasks.register(name, ThirdPartyNotices::class.java) { task ->
        task.artifactCoordinates.set(artifacts.map { all -> all.map { coordinatesOf(it) } })
        task.artifactFiles.set(artifacts.map { all -> all.map { it.file } })
        task.pomFiles.set(runtime.incoming.resolutionResult.rootComponent.map { pomsOf(handler, it) })
        task.suppliedTexts.set(supplied)
        task.ships.set(ships)
    }
}

/** An artifact's `group:module:version`, or what it is when it isn't a Maven module's, which has no POM. */
private fun coordinatesOf(artifact: ResolvedArtifactResult): String =
    when (val id = artifact.id.componentIdentifier) {
        is ModuleComponentIdentifier -> "${id.group}:${id.module}:${id.version}"
        else -> id.displayName
    }

/**
 * The POMs of the modules in the graph below [root], and of their parents, which may declare the
 * licences in their place. A separate query for each module, so every version of a parent is found.
 */
private fun pomsOf(
    handler: DependencyHandler,
    root: ResolvedComponentResult,
): List<File> {
    val seen = mutableSetOf<String>()
    var wanted = modulesBelow(root).filter { seen.add(it) }
    val poms = mutableListOf<File>()
    while (wanted.isNotEmpty()) {
        val query = handler.createArtifactResolutionQuery()
        for (coordinates in wanted) {
            val (group, module, version) = coordinates.split(':')
            query.forModule(group, module, version)
        }
        val found = query.withArtifacts(MavenModule::class.java, MavenPomArtifact::class.java).execute()
        // A POM that isn't there would only show later, as a library without a licence.
        for (component in found.components.filterIsInstance<UnresolvedComponentResult>()) {
            throw GradleException("Can't resolve ${component.id.displayName}, for its POM", component.failure)
        }
        val files =
            found.resolvedComponents.map { component ->
                val artifacts = component.getArtifacts(MavenPomArtifact::class.java)
                artifacts.filterIsInstance<UnresolvedArtifactResult>().firstOrNull()?.let {
                    throw GradleException("Can't download the POM of ${component.id.displayName}", it.failure)
                }
                artifacts.filterIsInstance<ResolvedArtifactResult>().singleOrNull()?.file
                    ?: throw GradleException("${component.id.displayName} has no POM")
            }
        poms += files
        wanted = files.mapNotNull { parsePom(it.readBytes()).parent }.filter { seen.add(it) }
    }
    return poms
}

private fun modulesBelow(root: ResolvedComponentResult): List<String> {
    val visited = linkedSetOf<ResolvedComponentResult>()
    val pending = ArrayDeque(listOf(root))
    while (pending.isNotEmpty()) {
        val component = pending.removeFirst()
        if (!visited.add(component)) continue
        component.dependencies.filterIsInstance<ResolvedDependencyResult>().forEach { pending += it.selected }
    }
    return visited.mapNotNull { (it.id as? ModuleComponentIdentifier)?.let { id -> "${id.group}:${id.module}:${id.version}" } }
}
