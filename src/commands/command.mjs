/** @import { Input, ValuesOf, Word } from "./types.d.mts" */

const OPTION = /--([a-z][a-z-]*)(?: ([^\s[\]()|-][^\s\])]*))?/g;
const WORD = /([<[])([a-z0-9][^\]>]*)[\]>]/g;

/** Input a command cannot use: a hint, not a failure. */
export class UsageError extends Error {}

function readSwitch(name, value) {
  if (/^(true|1|yes|on)$/i.test(value)) return true;
  if (/^(false|0|no|off)$/i.test(value)) return false;
  throw new UsageError(`--${name} is a switch: give it no value, or true or false (got "${value}").`);
}

// The usage line declares it: "<pool>" is a word it needs, "[pool]" one it can go without, "--json" a switch and "--mode
// header|query" an option with a value. Parsing, checks, help and completion follow from it.
/** @template Context */
export class Command {
  #options;
  words = /** @type {Word[]} */ ([]);

  /** @param {string} name @param {string} usage @param {string} about @param {(input: Input, context: Context) => unknown} run */
  constructor(name, usage, about, run) {
    this.name = name;
    this.usage = `${name} ${usage}`.trim();
    this.about = about;
    this.#options = new Map([...usage.matchAll(OPTION)].map(([, option = "", value]) => [option, value !== undefined]));
    this.words = [...usage.replace(OPTION, "").matchAll(WORD)].map(([, bracket, word = ""]) => ({
      name: word.replace("...", ""),
      isRequired: bracket === "<",
      isList: word.endsWith("..."),
      choices: word.includes("|") ? word.split("|") : [],
    }));
    this.run = run;
  }

  /** An option or a word it does not know stops a command before it does anything. */
  parse(program, given) {
    const args = [];
    const options = /** @type {Record<string, any>} */ ({});
    for (let i = 0; i < given.length; i++) {
      const word = given[i];
      if (word === "--") {
        args.push(...given.slice(i + 1));
        break;
      }
      if (!/^-(-|[A-Za-z])/.test(word)) {
        args.push(word);
        continue;
      }
      const [, name = word, value] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(word) ?? [];
      const takesValue = this.#options.get(name);
      if (takesValue === undefined)
        throw new UsageError(`"${program} ${this.name}" has no option ${word}, so nothing was done.`);
      if (!takesValue) options[name] = value === undefined || readSwitch(name, value);
      else if (value === undefined && (given[i + 1] ?? "--").startsWith("--"))
        throw new UsageError(`--${name} needs a value.`);
      else options[name] = value ?? given[++i];
    }
    const misused = () => new UsageError(`Usage: ${program} ${this.usage}`);
    const most = this.words.some(({ isList }) => isList) ? Infinity : this.words.length;
    const least = this.words.filter(({ isRequired }) => isRequired).length;
    if (args.length > most || args.length < least) throw misused();
    return { args, options, misused };
  }
}

export const helpOf = (program, commands) =>
  commands.map(({ usage, about }) => `  ${program} ${usage}\n      ${about}`).join("\n");

/** @template Context */
export class CommandTable {
  #program;
  #commands;

  constructor(program, /** @type {Command<Context>[]} */ commands) {
    this.#program = program;
    this.#commands = new Map(commands.map((command) => [command.name, command]));
  }

  has(name) {
    return this.#commands.has(name);
  }

  async run(name, /** @type {string[]} */ given, /** @type {Context} */ context) {
    const command = this.#commands.get(name);
    if (!command)
      throw new UsageError(`Unknown command "${name}". There are: ${[...this.#commands.keys()].join(", ")}.`);
    await command.run(command.parse(this.#program, given), context);
  }

  // A finished word offers nothing: Pi's Enter takes what is offered, and would not run the command.
  complete(line, /** @type {ValuesOf} */ valuesOf) {
    const before = line.trimStart().split(/\s+/);
    const typed = before.pop() ?? "";
    return this.#candidates(before, valuesOf)
      .filter(({ label }) => label.startsWith(typed) && label !== typed)
      .map((candidate) => ({ value: [...before, candidate.label].join(" "), ...candidate }));
  }

  #candidates(words, valuesOf) {
    const [name, ...before] = words;
    if (name === undefined)
      return [...this.#commands.values()].map(({ name: label, about }) => ({ label, description: about }));
    const word = this.#commands.get(name)?.words[before.length];
    if (!word) return [];
    return (word.choices.length ? word.choices : valuesOf(word.name, before)).map((label) => ({ label }));
  }
}
