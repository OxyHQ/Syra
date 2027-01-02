import { beforeEach, describe, expect, mock, test } from 'bun:test';
import React from 'react';

function host(name: string) {
  const Component = (props: Record<string, unknown>) => React.createElement(name, props);
  Component.displayName = name;
  return Component;
}
const openURL = mock(async (_url: string) => {});
mock.module('react-native', () => ({
  View: host('View'),
  Text: host('Text'),
  TextInput: host('TextInput'),
  TouchableOpacity: host('TouchableOpacity'),
  // Bun keeps one module mock per process, so every test file that stands in for
  // react-native declares all the primitives the others' components import.
  ScrollView: host('ScrollView'),
  Image: host('Image'),
  FlatList: host('FlatList'),
  StyleSheet: { create: <T,>(styles: T) => styles },
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Linking: { openURL: (url: string) => openURL(url) },
}));

const theme = {
  colors: {
    text: '#111',
    textSecondary: '#555',
    textTertiary: '#999',
    background: '#fff',
    backgroundSecondary: '#eee',
    card: '#fff',
    border: '#ddd',
    primary: '#06f',
  },
};
let translate: ((key: string, options?: Record<string, string | number>) => string) | undefined;
mock.module('../context/LiveConfigContext', () => ({
  useLiveConfig: () => ({ useTheme: () => theme, t: translate }),
}));

const { act, create } = await import('react-test-renderer');
const { RadioNotice } = await import('./RadioNotice');

const quiet = console.error;
console.error = (...args: unknown[]) => {
  if (String(args[0]).includes('react-test-renderer is deprecated')) return;
  quiet(...args);
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Renderer = ReturnType<typeof create>;
type Node = Renderer['root'];
const radio = {
  id: 'station-1',
  stationName: 'Radio Ejemplo',
  officialSiteUrl: 'https://radio.example.org',
};

function textOf(node: Node | string): string {
  if (typeof node === 'string') return node;
  return (node.children as (Node | string)[]).map(textOf).join('');
}

async function render() {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(<RadioNotice radio={radio} />);
  });
  return renderer;
}

beforeEach(() => {
  translate = undefined;
  openURL.mockClear();
});

describe('RadioNotice', () => {
  test('says whose broadcast it is and that it is played from the station website', async () => {
    const renderer = await render();
    expect(textOf(renderer.root)).toContain(
      'Official broadcast from Radio Ejemplo, played from its website',
    );
  });

  test("uses the host's translation, with the station filled in", async () => {
    translate = (key, options) =>
      key === 'agora.radio.label'
        ? `Emisión oficial de ${options?.station}, reproducida desde su web`
        : key;
    const renderer = await render();
    expect(textOf(renderer.root)).toContain(
      'Emisión oficial de Radio Ejemplo, reproducida desde su web',
    );
  });

  test("shows a licensed station's licence as a link to where it is written", async () => {
    const licensed = {
      ...radio,
      licence: {
        name: 'CC BY-NC-SA 4.0',
        url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      },
    };
    let renderer!: Renderer;
    await act(async () => {
      renderer = create(<RadioNotice radio={licensed} />);
    });
    expect(textOf(renderer.root)).toContain('Radio Ejemplo');
    expect(textOf(renderer.root)).toContain('Licence: CC BY-NC-SA 4.0');
    const links = renderer.root.findAll(
      (n) => typeof n.type !== 'string' && n.props.accessibilityRole === 'link',
    );
    expect(links).toHaveLength(2);
    await act(async () => links[1]?.props.onPress());
    expect(openURL).toHaveBeenCalledWith('https://creativecommons.org/licenses/by-nc-sa/4.0/');
  });

  test('has no licence line for a station without one', async () => {
    const renderer = await render();
    expect(textOf(renderer.root)).not.toContain('Licence');
  });

  test("links to the station's official site", async () => {
    const renderer = await render();
    const link = renderer.root.find(
      (n) => typeof n.type !== 'string' && n.props.accessibilityRole === 'link',
    );
    await act(async () => link.props.onPress());
    expect(openURL).toHaveBeenCalledWith('https://radio.example.org');
  });
});
