<script>
import { marked } from 'marked';
import DOMPurify from 'dompurify';

// An instance of our own: hooks are per instance, and the default one is
// shared with the shell and the dashboard.
const purifier = DOMPurify(window);

// An answer's links leave the page, so the conversation stays where it is.
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
});

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const renderer = new marked.Renderer();

// Raw HTML is shown as it was written: a placeholder such as <pod-name> would
// otherwise vanish as an unknown tag.
renderer.html = (html) => escapeHtml(html);

// The alt text only. Loading an image sends a request to a host the answer
// chose, and the answer is built on logs that anyone may have written to.
renderer.image = (href, title, text) => text;

// marked takes only ASCII characters as punctuation, so that it leaves the
// asterisks of **`v1.33`**（EOL） as they are, and by the markdown rules
// は**`v1.33`**です is not bold either, for want of spaces. Japanese and Chinese
// answers are full of both, so bold text needs no particular characters around it.
// An answer can also have bold text in bold text: **to **`v1.33`**（EOL） first**.
// Asterisks after a space cannot close bold text, so they open an inner one.
const STRONG =
  /^\*\*(?!\s)((?:`[^`\n]+`|[^*`\n]|(?<=\s)\*\*(?!\s)(?:`[^`\n]+`|[^*`\n])+(?<!\s)\*\*)+?)(?<!\s)\*\*(?!\*)/;

class Tokenizer extends marked.Tokenizer {
  emStrong(src, maskedSrc, prevChar) {
    const match = STRONG.exec(src);

    if (!match) {
      return super.emStrong(src, maskedSrc, prevChar);
    }

    return {
      type: 'strong',
      raw: match[0],
      text: match[1],
      tokens: this.lexer.inlineTokens(match[1], [])
    };
  }
}

const tokenizer = new Tokenizer();

// Renders the markdown of a Liz answer. A component of its own, so that text
// streaming into one answer does not parse the others again.
export default {
  name: 'LizMarkdown',

  props: {
    content: {
      type: String,
      default: ''
    }
  },

  computed: {
    html() {
      // The newline lets marked see a code block that is still streaming: it
      // takes an unclosed fence as one only after a complete line.
      const html = marked.parse(`${this.content}\n`, {
        renderer,
        tokenizer,
        gfm: true,
        breaks: true,
        headerIds: false,
        mangle: false
      });

      return purifier.sanitize(html, {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ['img', 'picture', 'audio', 'video', 'style', 'form'],
        FORBID_ATTR: ['style']
      });
    }
  }
};
</script>

<template>
  <!-- The markdown of an answer, run through DOMPurify -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="liz-md" v-html="html" />
</template>

<style lang="scss" scoped>
.liz-md {
  overflow-wrap: anywhere;

  :deep(> *) {
    margin: 0 0 10px;

    &:last-child {
      margin-bottom: 0;
    }
  }

  :deep(h1),
  :deep(h2),
  :deep(h3),
  :deep(h4),
  :deep(h5),
  :deep(h6) {
    font-size: 14px;
    font-weight: bold;
    line-height: 1.4;
  }

  :deep(h1) {
    font-size: 18px;
  }

  :deep(h2) {
    font-size: 16px;
  }

  :deep(ul),
  :deep(ol) {
    padding-left: 22px;
  }

  :deep(li > p) {
    margin: 0 0 4px;
  }

  :deep(code) {
    font-size: 12px;
  }

  :deep(pre) {
    padding: 10px 12px;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--border-radius);
    background-color: var(--input-bg, var(--body-bg));

    code {
      padding: 0;
      border: none;
      background: transparent;
      color: inherit;
      white-space: pre;
      overflow-wrap: normal;
    }
  }

  :deep(blockquote) {
    padding-left: 12px;
    border-left: 3px solid var(--border);
    color: var(--muted);
  }

  // A wide table scrolls in place instead of widening the page.
  :deep(table) {
    display: block;
    width: fit-content;
    max-width: 100%;
    overflow-x: auto;
    border-collapse: collapse;
    font-size: 13px;
    overflow-wrap: normal;
  }

  :deep(th),
  :deep(td) {
    padding: 4px 10px;
    border: 1px solid var(--border);
    text-align: left;
  }
}
</style>
