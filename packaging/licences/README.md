# Licence texts for packages that publish none

A release ships the licence texts of every third-party package it bundles (#44). `packaging/notices.ts` reads them from each package's own files: its licence (`LICENSE`, `LICENCE`, `COPYING`, or a font's `OFL.txt`) and its notices (`NOTICE`, and files such as `THIRD-PARTY-LICENSE` or `CopyrightNotice.txt`), with any ending. A notice alone is no licence. A few packages publish no licence, and the bundle fails until their texts are here, as their authors publish them for that version, in a folder named `<name>@<version>`:

- **`drizzle-orm@0.45.4/LICENSE`:** Apache-2.0, the `LICENSE` file of github.com/drizzle-team/drizzle-orm at the tag `0.45.4`. The npm package leaves it out, and the repository has no `NOTICE` file.
- **`abstract-logging@2.0.1/LICENSE`:** MIT. The package's Readme points to the author's licence page, jsumners.mit-license.org. That page is the MIT template of github.com/remy/mit-license (`licenses/MIT.ejs`), rendered for the copyright holder named in its `users/jsumners.json`. The year is left out, because that page shows whichever year it is viewed in. The repository, github.com/jsumners/abstract-logging, has no licence file.

A text here is used only for the version its folder names, and only while that version ships no licence of its own: the package's own notices still go along with it.

**After an upgrade** the bundle fails again, since a new version may change its terms or add a `NOTICE`. Check the repository again at the new version's tag, then rename the folder with `git mv`, and change the text if the new version's differs. When a package starts to ship its licence, remove its folder here.
