// domutils 4 delegates node type guards to domhandler. Older importer and
// css-select modules still expect these exports on their domutils adapter.
export * from "domutils";
export { isTag, isText, isComment, isCDATA, isDocument, isDirective, hasChildren } from "domhandler";
