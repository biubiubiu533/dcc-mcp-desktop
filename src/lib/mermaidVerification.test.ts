import { describe, expect, it } from 'vitest';
import {
  classifyMermaidSource,
  extractMermaidBlocks,
  verifyRenderedMermaidBlock,
} from './mermaidVerification';

const VALID_FLOWCHART = `flowchart TD
  A[Start] --> B{Theme}
  B -->|Dark| C[Apply dark]
  B -->|Light| D[Apply light]`;

describe('mermaidVerification', () => {
  it('classifies valid flowcharts, unsupported types, and parse failures', () => {
    expect(classifyMermaidSource(VALID_FLOWCHART)).toEqual({
      supported: true,
      diagramType: 'flowchart',
      status: 'ok',
    });

    const seq = classifyMermaidSource('sequenceDiagram\n  Alice->>Bob: Hi');
    expect(seq.status).toBe('ok');
    expect(classifyMermaidSource('sequenceDiagram\n  incomplete').status).toBe('parse_error');
    expect(classifyMermaidSource('pie\n  "A" : 1').status).toBe('unsupported');
    expect(seq.diagramType).toBe('sequenceDiagram');

    expect(classifyMermaidSource('').status).toBe('parse_error');
    expect(classifyMermaidSource('not a diagram\nA --> B').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  A -->').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  subgraph G\n  A --> B').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  A[Unclosed --> B').status).toBe('parse_error');

    // Semicolon statement separators supported by Mermaid renderer.
    expect(classifyMermaidSource('flowchart TD;\n  A --> B').status).toBe('ok');
    expect(classifyMermaidSource('flowchart TD;\n  subgraph G\n  A --> B\n  end;').status).toBe('ok');

    // Repeated unfinished directives must complete in linear time.
    const repeatedOpeners = 'flowchart TD\n  A --> B\n' + '%%{\n'.repeat(25_000);
    expect(classifyMermaidSource(repeatedOpeners).status).toBe('ok');
  });

  it('extracts fenced mermaid blocks from markdown', () => {
    const md = [
      '# Report',
      '```mermaid',
      VALID_FLOWCHART,
      '```',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');
    const blocks = extractMermaidBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('flowchart TD');
  });

  it.each(['dark', 'light'] as const)('verifies rendered SVG output in %s theme across chat and report surfaces', (theme) => {
    for (const surface of ['chat', 'report'] as const) {
      // Tab opened / container missing or empty must NOT count as rendered success.
      expect(verifyRenderedMermaidBlock(null, VALID_FLOWCHART, theme, surface).status).toBe('pending');
      expect(
        verifyRenderedMermaidBlock(
          { querySelector: () => null, textContent: 'Loading...' },
          VALID_FLOWCHART,
          theme,
          surface,
        ).status,
      ).toBe('pending');

      // Rendered SVG output counts as success.
      const rendered = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) => (selector === 'svg.av-diagram-svg' ? { innerHTML: '<g></g>' } : null),
          textContent: '',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(rendered).toMatchObject({
        status: 'rendered',
        diagramType: 'flowchart',
        theme,
        surface,
        hasSvg: true,
      });

      // Renderer syntax error marker overrides SVG presence.
      const failed = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) => {
            if (selector.includes('data-diagram-kind="fallback"')) return null;
            if (selector.includes('error')) return { textContent: 'Syntax error in text' };
            return { innerHTML: '<g></g>' };
          },
          textContent: 'Syntax error in text',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(failed.status).toBe('parse_error');
      expect(failed.hasSvg).toBe(false);

      // Error icon/text marker with empty text still reports parse_error.
      const emptyErrorMarker = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) => {
            if (selector.includes('data-diagram-kind="fallback"')) return null;
            if (selector.includes('.error-icon') || selector.includes('.error-text')) {
              return { textContent: '' };
            }
            return { innerHTML: '<g></g>' };
          },
          textContent: '',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(emptyErrorMarker.status).toBe('parse_error');
      expect(emptyErrorMarker.hasSvg).toBe(false);

      // Valid flowchart whose node label contains "Syntax error" must remain rendered.
      const syntaxLabelRendered = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) => (selector === 'svg.av-diagram-svg' ? { innerHTML: '<g></g>' } : null),
          textContent: 'Syntax error',
        },
        'flowchart TD\n  A[Syntax error] --> B[Report]',
        theme,
        surface,
      );
      expect(syntaxLabelRendered.status).toBe('rendered');
      expect(syntaxLabelRendered.hasSvg).toBe(true);

      // AgentDiagramBlock fallback mode counts as parse failure, never rendered.
      const fallback = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) =>
            selector.includes('data-diagram-kind="fallback"') ? { innerHTML: '' } : null,
          textContent: '',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(fallback.status).toBe('parse_error');
      expect(fallback.hasSvg).toBe(false);

      // Unsupported diagram type stays distinct from parse failure.
      const unsupported = verifyRenderedMermaidBlock(
        { querySelector: () => ({ innerHTML: '<g></g>' }), textContent: '' },
        'pie\n  "Dark" : 60\n  "Light" : 40',
        theme,
        surface,
      );
      expect(unsupported.status).toBe('unsupported');
      expect(unsupported.diagramType).toBe('pie');
    }
  });
});
