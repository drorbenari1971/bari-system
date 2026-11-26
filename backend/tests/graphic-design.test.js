// Post graphics designed by Claude: the design is cleaned, text fits the image, both sizes are
// drawn as PNG, and the image service picks the provider. Claude itself is replaced by a stub.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolate } from './helpers.js';

const cleanup = isolate();
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.OPENAI_API_KEY;
delete process.env.IMAGE_PROVIDER;
const { default: sharp } = await import('sharp');
const design = await import('../services/graphicDesign.js');
const images = await import('../services/images.js');
const { MEDIA_DIR } = await import('../db.js');
after(cleanup);

test('a design from Claude is cleaned: unknown values fall back, long texts are cut, tips need items', () => {
  const s = design.normalizeSpec({ layout: 'poster', palette: 'neon', headline: 'א'.repeat(200), items: ['', 'a', 'b', 'c', 'd', 'e'], showJar: 'yes' });
  assert.equal(s.layout, 'headline');
  assert.equal(s.palette, 'sage');
  assert.equal(s.headline.length, 70);
  assert.deepEqual(s.items, ['a', 'b', 'c', 'd']);
  assert.equal(s.showJar, false);
  assert.equal(design.normalizeSpec({ layout: 'tips', items: [] }).layout, 'headline', 'tips without tips');
  assert.equal(design.normalizeSpec({}).headline, 'בריא', 'never an empty image');
});

test('text is wrapped and shrunk to fit the width', () => {
  const text = 'ארבע סיבות טובות לשתות ציר עצמות חם בכל בוקר של החורף';
  const { size, lines } = design.fit(text, { size: 88, min: 46, maxWidth: 888, maxLines: 3, bold: true });
  assert.ok(lines.length <= 3);
  assert.ok(size <= 88 && size >= 46);
  for (const l of lines) assert.ok(design.textWidth(l, size, true) <= 888, l);
  assert.equal(lines.join(' '), text, 'no word lost');
});

test('texts are escaped in the SVG, and every line is right-to-left', () => {
  const svg = design.toSvg(design.normalizeSpec({ headline: 'גהי <b> & "טאלו"', cta: "בוא'ו" }), 'feed');
  assert.ok(svg.includes('גהי &lt;b&gt; &amp; &quot;טאלו&quot;'));
  assert.ok(!svg.includes('<b>'));
  for (const t of svg.match(/<text [^>]*>[^<]*[֐-׿][^<]*<\/text>/g)) assert.match(t, /direction="rtl"/);
});

test('every layout and palette draws a feed (1080x1080) and a story (1080x1920) PNG', async () => {
  for (const layout of design.LAYOUTS) {
    for (const palette of design.PALETTE_NAMES) {
      const spec = design.normalizeSpec({ layout, palette, eyebrow: 'טיפ של בריא', headline: 'ערכת ציר עצמות שבועית', subline: '7 צנצנות, אחת לכל בוקר', items: ['טיפ ראשון', 'טיפ שני'], badge: '₪99', cta: 'להזמנה בהודעה', showJar: true });
      for (const [kind, h] of [['feed', 1080], ['story', 1920]]) {
        const meta = await sharp(await design.renderPng(spec, kind)).metadata();
        assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1080, h], `${layout}/${palette}/${kind}`);
      }
    }
  }
});

test('a design too tall for the feed drops the jar and shrinks, instead of running into the wordmark', () => {
  const spec = design.normalizeSpec({ layout: 'offer', badge: '₪99', eyebrow: 'מבצע', headline: 'ערכת ציר עצמות שבועית לכל המשפחה', subline: '7 צנצנות, אחת לכל בוקר. עד יום שישי בלבד, או עד גמר המלאי.', cta: 'להזמנה בהודעה פרטית', showJar: true });
  const svg = design.toSvg(spec, 'feed');
  assert.ok(!svg.includes('url(#shine)"/>\n    <rect'), 'no jar');
  const ys = [...svg.matchAll(/<text [^>]*y="(\d+)"/g)].map((m) => Number(m[1]));
  const wordmarkY = 1080 - 64;
  assert.ok(ys.filter((y) => y !== wordmarkY).every((y) => y < wordmarkY - 40), 'content stays above the wordmark');
});

test('without an OpenAI key, post images are Claude designs, drawn in both sizes', async () => {
  assert.equal(images.imageProvider(), 'claude');
  assert.equal(images.imagesConfigured(), true);
  let asked = null;
  images._setImageDeps({ designGraphic: async (args) => { asked = args; return { layout: 'offer', palette: 'honey', eyebrow: '', headline: 'גהי במבצע', subline: '', items: [], badge: '₪70', cta: '', showJar: true }; } });
  const r = await images.generatePostImages({ postId: 7, prompt: 'גרפיקת מבצע', product: 'ghee', post: { headline: 'גהי', body: 'גוף', cta: 'להזמנה' } });
  assert.equal(r.demo, false);
  assert.equal(r.design.layout, 'offer');
  assert.deepEqual(asked, { post: { headline: 'גהי', body: 'גוף', cta: 'להזמנה', product: 'ghee' }, brief: 'גרפיקת מבצע' });
  const feed = await sharp(path.join(MEDIA_DIR, path.basename(r.feed))).metadata();
  const story = await sharp(path.join(MEDIA_DIR, path.basename(r.story))).metadata();
  assert.deepEqual([feed.width, feed.height, story.width, story.height], [1080, 1080, 1080, 1920]);
  assert.match(r.feed, /^\/media\/post-7-feed-\d+\.png$/);
});

test('IMAGE_PROVIDER chooses; OpenAI is the default only when its key is set', () => {
  process.env.OPENAI_API_KEY = 'x';
  assert.equal(images.imageProvider(), 'openai');
  process.env.IMAGE_PROVIDER = 'claude';
  assert.equal(images.imageProvider(), 'claude');
  process.env.IMAGE_PROVIDER = 'openai';
  delete process.env.OPENAI_API_KEY;
  assert.equal(images.imagesConfigured(), false, 'openai chosen without its key: placeholders');
  delete process.env.IMAGE_PROVIDER;
  assert.ok(fs.existsSync(MEDIA_DIR));
});
