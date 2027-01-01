# Licence texts for packages that publish none

A release ships the licence texts of every third-party package it bundles (#44). `packaging/notices.ts` reads them from each package's own files: `LICENSE`, `LICENCE`, `COPYING` and `NOTICE`, with any ending. A few packages publish none, and the bundle fails until their texts are here, in a folder named after the package, as their authors publish them:

- **`drizzle-orm/LICENSE`:** Apache-2.0, the `LICENSE` file of github.com/drizzle-team/drizzle-orm at the tag `0.45.4`. The npm package leaves it out, and the repository has no `NOTICE` file.
- **`abstract-logging/LICENSE`:** MIT. The package's Readme points to the author's licence page, jsumners.mit-license.org. That page is the MIT template of github.com/remy/mit-license (`licenses/MIT.ejs`), rendered for the copyright holder named in its `users/jsumners.json`. The year is left out, because that page shows whichever year it is viewed in. The repository, github.com/jsumners/abstract-logging, has no licence file.

A text here is used only for a package that ships none of its own. When a package starts to ship one, remove its folder here.
