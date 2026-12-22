// Colors code a little: comments, texts, numbers and keywords. It doesn't understand any language, so
// where it isn't sure it leaves the text as it is.

const words = (text) => new Set(text.split(' '))
const CURLY = words('abstract as async await base bool boolean break byte case catch char class const constexpr continue crate debugger declare default defer delegate delete do double dyn else enum event explicit export extends extern false final finally fixed float fn for foreach from func function get global go goto guard if impl implements import in inline instanceof int interface internal is keyof let lock long loop macro match mod module mut namespace native never new nil null nullptr object of operator out override package params private protected pub public readonly record ref return sealed select self set short signed sizeof static str string struct super switch synchronized template this throw throws trait true try type typeof uint undefined union unsafe unsigned using val var virtual void volatile when where while with yield')
const PYTHON = words('and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return self True try while with yield')
const RUBY = words('alias and begin break case class def do else elsif end ensure false for if in module next nil not or raise redo rescue retry return self super then true undef unless until when while yield require')
const SHELL = words('case do done elif else esac export fi for function if in local return set then until while')
const SQL = words('add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full function group having if in index inner insert into is join key left like limit not null on or order outer primary references return returns right rollback select set table then transaction union unique update values view when where with')
const PLAIN = words('true false null yes no on off')

/** How each kind of language writes comments and texts. */
const curly = { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'", '`'], keywords: CURLY }
const hash = (keywords, more = {}) => ({ line: ['#'], block: [], quotes: ['"', "'"], keywords, ...more })
const LANGUAGES = {
  'js mjs cjs jsx ts mts cts tsx java kt kts cs go rs c h cc cpp hpp swift php dart scala groovy proto zig': curly,
  'css scss less': { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'"], keywords: new Set() },
  'py pyi': hash(PYTHON, { block: [['"""', '"""'], ["'''", "'''"]] }),
  rb: hash(RUBY),
  'sh bash zsh ps1 dockerfile makefile': hash(SHELL),
  'yml yaml toml ini conf env properties tf': hash(PLAIN),
  json: { line: [], block: [], quotes: ['"'], keywords: PLAIN },
  'jsonc json5': { ...curly, keywords: PLAIN },
  sql: { line: ['--'], block: [['/*', '*/']], quotes: ["'"], keywords: SQL, isAnyCase: true },
  'html htm xml svg vue svelte xaml csproj': { line: [], block: [['<!--', '-->']], quotes: ['"'], keywords: new Set() },
  lua: { line: ['--'], block: [['--[[', ']]']], quotes: ['"', "'"], keywords: words('and break do else elseif end false for function if in local nil not or repeat return then true until while') }
}
const byEnding = new Map(Object.entries(LANGUAGES).flatMap(([endings, language]) => endings.split(' ').map((ending) => [ending, language])))

/** The language of a file by its name, or undefined. */
export function languageOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  return byEnding.get(name.slice(name.lastIndexOf('.') + 1))
}

const LONGEST_LINE = 2000

/**
 * Splits a line into pieces with a kind. `inside` is how a comment or a text over several lines ends, when
 * the line before didn't end it.
 * @returns {{ pieces: { text: string, kind: '' | 'comment' | 'string' | 'number' | 'keyword' }[], inside: string | null }}
 */
export function highlight(text, language, inside = null) {
  if (!language || text.length > LONGEST_LINE) return { pieces: [{ text, kind: '' }], inside: null }
  const pieces = []
  const add = (part, kind) => {
    if (!part) return
    if (pieces.at(-1)?.kind === kind) pieces.at(-1).text += part
    else pieces.push({ text: part, kind })
  }
  let at = 0
  if (inside) {
    const end = text.indexOf(inside)
    if (end < 0) return { pieces: [{ text, kind: kindOf(inside) }], inside }
    at = end + inside.length
    add(text.slice(0, at), kindOf(inside))
  }
  while (at < text.length) {
    const rest = text.slice(at)
    const block = language.block.find(([start]) => rest.startsWith(start))
    if (block) {
      const [start, end] = block
      const found = rest.indexOf(end, start.length)
      if (found < 0) {
        add(rest, kindOf(end))
        return { pieces, inside: end }
      }
      add(rest.slice(0, found + end.length), kindOf(end))
      at += found + end.length
      continue
    }
    const isStart = at === 0 || /[\s;,(){}[\]]/.test(text[at - 1])
    // In a shell or in YAML, a # in the middle of a word is a part of it.
    if (language.line.some((sign) => rest.startsWith(sign) && (sign !== '#' || isStart))) {
      add(rest, 'comment')
      break
    }
    if (language.quotes.includes(rest[0])) {
      const string = stringIn(rest)
      add(string, string.length > 1 ? 'string' : '')
      at += string.length
      continue
    }
    const [word] = rest.match(/^[\p{L}_$][\p{L}\p{N}_$-]*|^\d[\w.]*|^\s+|^./su)
    const plain = language === byEnding.get('css') ? word : word.replace(/-.*$/su, '') || word
    add(plain, /^\d/.test(plain) ? 'number' : language.keywords.has(language.isAnyCase ? plain.toLowerCase() : plain) ? 'keyword' : '')
    at += plain.length
  }
  return { pieces, inside: null }
}

const kindOf = (end) => (/["']/.test(end) ? 'string' : 'comment')

/** A text in quotes. Without an end in this line, only the quote itself: it can be an apostrophe. */
function stringIn(rest) {
  for (let i = 1; i < rest.length; i++) {
    if (rest[i] === '\\') i++
    else if (rest[i] === rest[0]) return rest.slice(0, i + 1)
  }
  return rest[0]
}

/** Puts the kinds of the code and the changed words of a line together. Both cover all of it. */
export function mix(pieces, parts) {
  if (!parts) return pieces.map((piece) => ({ ...piece, isChanged: false }))
  const mixed = []
  let [p, used] = [0, 0]
  for (const { text, isChanged } of parts) {
    let left = text.length
    while (left > 0 && p < pieces.length) {
      const taken = pieces[p].text.slice(used, used + left)
      mixed.push({ text: taken, kind: pieces[p].kind, isChanged })
      left -= taken.length
      used += taken.length
      if (used >= pieces[p].text.length) [p, used] = [p + 1, 0]
    }
  }
  return mixed
}
