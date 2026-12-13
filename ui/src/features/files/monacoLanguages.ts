// Monarch tokenizers for languages Monaco does not ship. Editor modules
// import this file, so it loads with Monaco. Token names follow the rules
// in monacoTheme.ts.
import * as monaco from "monaco-editor";

type Language = monaco.languages.IMonarchLanguage;
type Configuration = monaco.languages.LanguageConfiguration;

const makeDirectives = [
  "include",
  "-include",
  "sinclude",
  "ifeq",
  "ifneq",
  "ifdef",
  "ifndef",
  "else",
  "endif",
  "define",
  "endef",
  "undefine",
  "export",
  "unexport",
  "override",
  "private",
  "vpath",
];

const makeFunctions = [
  "subst",
  "patsubst",
  "strip",
  "findstring",
  "filter",
  "filter-out",
  "sort",
  "word",
  "wordlist",
  "words",
  "firstword",
  "lastword",
  "dir",
  "notdir",
  "suffix",
  "basename",
  "addsuffix",
  "addprefix",
  "join",
  "wildcard",
  "realpath",
  "abspath",
  "error",
  "warning",
  "info",
  "shell",
  "origin",
  "flavor",
  "foreach",
  "if",
  "or",
  "and",
  "intcmp",
  "call",
  "eval",
  "file",
  "value",
  "let",
];

/** GNU Make. A line that starts with a tab is a recipe line. */
const makefileLanguage: Language = {
  defaultToken: "",
  directives: makeDirectives,
  functions: makeFunctions,
  tokenizer: {
    root: [
      // Recipe prefixes such as `@` and `-` read as keywords.
      [/^\t[@+-]*/, { token: "keyword", next: "@recipe" }],
      [/(define)(\s+)([\w.-]+)/, ["keyword", "", "variable"]],
      [/([\w.-]+)(\s*)(:::=|::=|:=|\?=|\+=|!=|=)/, ["variable", "", "operator"]],
      [/^\.[A-Z_]+(?=\s*:)/, "keyword"],
      [/^([^\s:#=][^:#=]*?)(\s*)(::?)(?!=)/, ["type", "", "delimiter"]],
      { include: "@references" },
      [/[\w.-]+/, { cases: { "@directives": "keyword", "@default": "" } }],
      [/\\./, ""],
      [/#.*$/, "comment"],
      [/\s+/, ""],
    ],
    // Ends at the first line that does not start with a tab.
    recipe: [
      [/^(?!\t)/, { token: "", next: "@pop" }],
      [/^\t[@+-]*/, "keyword"],
      { include: "@references" },
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/'[^']*'/, "string"],
      [/#.*$/, "comment"],
      [/(?:[^\s"'$\\]|\\.)+/, ""],
      [/\s+/, ""],
    ],
    references: [
      [/\$\$/, ""],
      [/\$[({]/, { token: "variable", next: "@referenceName" }],
      [/\$[\w@%<?^+|*]/, "variable"],
    ],
    // `$(name ...)`: a function name reads as a keyword, any other as a variable.
    referenceName: [
      [
        /[\w.-]+/,
        {
          cases: {
            "@functions": { token: "keyword", switchTo: "@referenceArgs" },
            "@default": { token: "variable", switchTo: "@referenceArgs" },
          },
        },
      ],
      [/(?=.)/, { token: "", switchTo: "@referenceArgs" }],
    ],
    referenceArgs: [
      [/[)}]/, { token: "variable", next: "@pop" }],
      { include: "@references" },
      [/[({]/, { token: "", next: "@parens" }],
      [/[^$(){}]+/, ""],
    ],
    parens: [
      [/[)}]/, { token: "", next: "@pop" }],
      [/[({]/, { token: "", next: "@push" }],
      { include: "@references" },
      [/[^$(){}]+/, ""],
    ],
  },
};

const variableReference = /\$\{[^}]*\}|\$[A-Za-z_]\w*/;

/** `.env` files. Quotes count only at the start of a value, as in dotenv. */
const dotenvLanguage: Language = {
  defaultToken: "",
  tokenizer: {
    root: [
      [/^\s*#.*$/, "comment"],
      [/^\s*export(?=\s)/, "keyword"],
      [/[A-Za-z_][\w.-]*/, "variable"],
      [/=/, { token: "delimiter", next: "@value" }],
      [/\s+/, ""],
    ],
    value: [
      [/^/, { token: "", next: "@pop" }],
      [/\s*"/, { token: "string", switchTo: "@doubleQuoted" }],
      [/\s*'/, { token: "string", switchTo: "@singleQuoted" }],
      [/(?=.)/, { token: "", switchTo: "@unquoted" }],
    ],
    // Double and single quoted values may span lines.
    doubleQuoted: [
      [/[^"\\$]+/, "string"],
      [/\\./, "string.escape"],
      [variableReference, "variable"],
      [/[\\$]/, "string"],
      [/"/, { token: "string", switchTo: "@unquoted" }],
    ],
    singleQuoted: [
      [/[^']+/, "string"],
      [/'/, { token: "string", switchTo: "@unquoted" }],
    ],
    unquoted: [
      [/^/, { token: "", next: "@pop" }],
      [/\s+#.*$/, "comment"],
      [variableReference, "variable"],
      [/[^\s$]+|\$/, "string"],
      [/\s+/, ""],
    ],
  },
};

/**
 * Astro: TypeScript frontmatter between `---` lines, then HTML. Monaco's
 * HTML tokenizer covers script and style tags. Expressions in braces stay
 * plain.
 */
const astroLanguage: Language = {
  defaultToken: "",
  tokenizer: {
    root: [
      [/^---\s*$/, { token: "delimiter", next: "@frontmatter", nextEmbedded: "typescript" }],
      [/./, { token: "@rematch", next: "@body", nextEmbedded: "html" }],
    ],
    frontmatter: [[/^---\s*$/, { token: "delimiter", next: "@pop", nextEmbedded: "@pop" }]],
    // Markup runs to the end of the file. Monarch needs a pop rule, and this
    // one never matches.
    body: [[/[^\s\S]/, { token: "", next: "@pop", nextEmbedded: "@pop" }]],
  },
};

const hashComments: Configuration = {
  comments: { lineComment: "#" },
  brackets: [
    ["(", ")"],
    ["{", "}"],
  ],
  autoClosingPairs: [
    { open: "(", close: ")" },
    { open: "{", close: "}" },
    { open: '"', close: '"', notIn: ["string"] },
    { open: "'", close: "'", notIn: ["string"] },
  ],
};

const astroConfiguration: Configuration = {
  comments: { blockComment: ["<!--", "-->"] },
  brackets: [
    ["<!--", "-->"],
    ["<", ">"],
    ["{", "}"],
    ["(", ")"],
    ["[", "]"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: '"', close: '"', notIn: ["string"] },
    { open: "'", close: "'", notIn: ["string"] },
    { open: "`", close: "`", notIn: ["string"] },
  ],
};

const languages: [id: string, language: Language, configuration: Configuration][] = [
  ["makefile", makefileLanguage, hashComments],
  ["dotenv", dotenvLanguage, hashComments],
  ["astro", astroLanguage, astroConfiguration],
];

for (const [id, language, configuration] of languages) {
  monaco.languages.register({ id });
  monaco.languages.setMonarchTokensProvider(id, language);
  monaco.languages.setLanguageConfiguration(id, configuration);
}
