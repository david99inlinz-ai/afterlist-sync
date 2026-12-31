import {readFileSync} from 'node:fs';
import {replay} from './index.mjs';

function main(args) {
  if (args.length === 1 && ['--help','-h'].includes(args[0])) {
    return 'Usage: node cli.mjs [FILE|-]\nReplay one UTF-8 JSON event trace; default input is stdin.\n';
  }
  if (args.length > 1 || (args[0]?.startsWith('-') && args[0] !== '-')) throw new Error('expected FILE or -');
  let bytes;
  try { bytes = readFileSync(!args[0] || args[0] === '-' ? 0 : args[0]); }
  catch { throw new Error('input file cannot be read'); }
  let input;
  try { input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { throw new Error('input must be valid UTF-8 JSON'); }
  return JSON.stringify(replay(input),null,2)+'\n';
}

try {
  process.stdout.write(main(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`afterlist-sync: ${error.message}\n`);
  process.exitCode = 2;
}
