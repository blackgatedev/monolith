// Discord markdown parser (integrations/discord/client/mdparse.ts).
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/discord-markdown.test.ts
import { formatTimestamp, isJumbo, parseInlineMarkdown, parseMarkdown, toPlain, type MdNode } from '../src/integrations/discord/client/mdparse.ts';

let passed = 0, failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; return; }
  failed++;
  console.log(`✗ ${name}\n   got  ${g}\n   want ${w}`);
}
const p = (s: string) => parseMarkdown(s);
const T = (v: string): MdNode => ({ t: 'text', v });

eq('plain', p('hello world'), [T('hello world')]);
eq('bold', p('a **b** c'), [T('a '), { t: 'b', c: [T('b')] }, T(' c')]);
eq('italic star', p('*hi*'), [{ t: 'i', c: [T('hi')] }]);
eq('italic underscore', p('_hi_'), [{ t: 'i', c: [T('hi')] }]);
eq('snake_case stays text', p('snake_case_name'), [T('snake_case_name')]);
eq('underline', p('__u__'), [{ t: 'u', c: [T('u')] }]);
eq('bold italic', p('***x***'), [{ t: 'b', c: [{ t: 'i', c: [T('x')] }] }]);
eq('strike', p('~~gone~~'), [{ t: 's', c: [T('gone')] }]);
eq('spoiler', p('||secret||'), [{ t: 'spoiler', c: [T('secret')] }]);
eq('nested', p('**bold _it_**'), [{ t: 'b', c: [T('bold '), { t: 'i', c: [T('it')] }] }]);
eq('escape', p('\\*not italic\\*'), [T('*not italic*')]);
eq('inline code keeps markup', p('`**x**`'), [{ t: 'code', v: '**x**' }]);
eq('double backtick code', p('`` a`b ``'), [{ t: 'code', v: 'a`b' }]);
eq('code block lang', p('```ts\nconst a = 1;\n```'), [{ t: 'codeblock', lang: 'ts', v: 'const a = 1;' }]);
eq('code block no lang', p('```\nx *y*\n```'), [{ t: 'codeblock', lang: '', v: 'x *y*' }]);
eq('code block inline', p('see ```a b``` ok'), [T('see '), { t: 'codeblock', lang: '', v: 'a b' }, T(' ok')]);
eq('quote lines', p('> one\n> two\nafter'), [{ t: 'quote', c: [T('one'), { t: 'br' }, T('two')] }, T('after')]);
eq('quote rest', p('>>> all\nof it'), [{ t: 'quote', c: [T('all'), { t: 'br' }, T('of it')] }]);
eq('not a quote', p('a > b'), [T('a > b')]);
eq('header', p('# Big\ntext'), [{ t: 'h', level: 1, c: [T('Big')] }, T('text')]);
eq('h3', p('### small'), [{ t: 'h', level: 3, c: [T('small')] }]);
eq('#channel-ish text is not a header', p('#general'), [T('#general')]);
eq('subtext', p('-# tiny'), [{ t: 'sub', c: [T('tiny')] }]);
eq('list', p('- a\n- **b**'), [{ t: 'list', ordered: false, start: 1, items: [[T('a')], [{ t: 'b', c: [T('b')] }]] }]);
eq('ordered list', p('3. x\n4. y'), [{ t: 'list', ordered: true, start: 3, items: [[T('x')], [T('y')]] }]);
eq('user mention', p('hi <@123> and <@!456>'), [T('hi '), { t: 'user', id: '123' }, T(' and '), { t: 'user', id: '456' }]);
eq('role + channel', p('<@&7> <#8>'), [{ t: 'role', id: '7' }, T(' '), { t: 'channel', id: '8' }]);
eq('everyone/here', p('@everyone @here'), [{ t: 'everyone' }, T(' '), { t: 'here' }]);
eq('custom emoji', p('<:blob:99> <a:dance:100>'), [{ t: 'emoji', animated: false, name: 'blob', id: '99' }, T(' '), { t: 'emoji', animated: true, name: 'dance', id: '100' }]);
eq('timestamp', p('<t:1700000000:R>'), [{ t: 'ts', ts: 1700000000, style: 'R' }]);
eq('timestamp default style', p('<t:1700000000>'), [{ t: 'ts', ts: 1700000000, style: 'f' }]);
eq('slash command', p('</ping:42>'), [{ t: 'cmd', name: 'ping', id: '42' }]);
eq('bare url', p('go https://example.com/a?b=1.'), [T('go '), { t: 'link', url: 'https://example.com/a?b=1', c: null }, T('.')]);
eq('autolink', p('<https://example.com>'), [{ t: 'link', url: 'https://example.com', c: null }]);
eq('masked link', p('[**Docs**](https://example.com/docs)'), [{ t: 'link', url: 'https://example.com/docs', c: [{ t: 'b', c: [T('Docs')] }] }]);
eq('javascript: masked link refused', p('[x](javascript:alert(1))'), [T('[x](javascript:alert(1))')]);
eq('newline', p('a\nb'), [T('a'), { t: 'br' }, T('b')]);
eq('inline-only ignores headers', parseInlineMarkdown('# not a header'), [T('# not a header')]);
eq('unclosed stays text', p('**open'), [T('**open')]);
eq('deep nesting bounded', p('*'.repeat(400)).length > 0, true);

eq('jumbo emoji', isJumbo(p('😀 🎉')), true);
eq('jumbo custom', isJumbo(p('<:blob:1>')), true);
eq('not jumbo', isJumbo(p('hi 😀')), false);
eq('flag + zwj jumbo', isJumbo(p('🇺🇸 👨‍👩‍👧')), true);

eq('plain text', toPlain(p('**hi** <@1> <#2>'), { user: () => 'John', channel: () => 'general' }), 'hi @John #general');
eq('relative ts', formatTimestamp(1000, 'R', 1000_000 + 3_600_000), '1 hour ago');

console.log(`discord markdown: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
