# foliate-js (vendored)

E-book renderer used by the bookshelf for EPUB and MOBI. Copied from
<https://github.com/johnfactotum/foliate-js>, commit
`78914aef4466eb960965702401634c2cb348e9b1` (MIT, see `LICENSE`). The author
publishes no releases, and the npm package of the same name is not theirs.

Only the files the bookshelf needs are here. **One change:** the book iframes
(`paginator.js`, `fixed-layout.js`) no longer get `allow-scripts`, so a script
hidden in a book cannot run and read the session. Keep it when updating.

`vendor/zip.js` and `vendor/fflate.js` are the minified builds from the same
commit; their licences are in `vendor/LICENSES`.
