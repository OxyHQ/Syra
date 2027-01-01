/**
 * The build renders this document for the home route. The web app reuses the
 * same content below the catalogue (`components/HomeAbout.web.tsx`).
 * The app bundles this module: import nothing build-only here.
 */
import type { CSSProperties, MouseEvent } from 'react';
import { HOME_ABOUT, HOME_HEADING } from './home';
import { FOOTER_LINKS, HOME_LINKS, MAKER } from './site';

const column: CSSProperties = { margin: 'auto', maxWidth: 640 };
const title: CSSProperties = { margin: 0, fontSize: 32, fontWeight: 700, lineHeight: 1.2 };
const question: CSSProperties = { margin: '24px 0 0', fontSize: 20, fontWeight: 700 };
const paragraph: CSSProperties = { margin: '12px 0 0', opacity: 0.8 };
const linkRow: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 24 };
const footer: CSSProperties = {
  margin: '0 auto',
  width: '100%',
  maxWidth: 640,
  paddingTop: 24,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 16,
  opacity: 0.8,
};
const link: CSSProperties = { color: 'inherit' };

const section = ({ heading, paragraphs }: (typeof HOME_ABOUT)[number]) => (
  <section key={heading}>
    <h2 style={question}>{heading}</h2>
    {paragraphs.map((text) => (
      <p key={text} style={paragraph}>
        {text}
      </p>
    ))}
  </section>
);

/** The heading and the first question. */
export const HomeIntro = () => (
  <>
    <h1 style={title}>{HOME_HEADING}</h1>
    {HOME_ABOUT.slice(0, 1).map(section)}
  </>
);

/**
 * The other questions and the links. The app passes `onNavigate` so that a
 * plain click on one of this site's pages does not reload it.
 */
export const HomeDetails = ({ onNavigate }: { onNavigate?: (path: string) => void }) => {
  const follow = (href: string) => (event: MouseEvent) => {
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (!onNavigate || !href.startsWith('/') || event.button !== 0 || modified) return;
    event.preventDefault();
    onNavigate(href);
  };
  return (
    <>
      {HOME_ABOUT.slice(1).map(section)}
      <nav style={linkRow}>
        {HOME_LINKS.map(({ href, label }) => (
          <a key={href} href={href} onClick={follow(href)} style={link}>
            {label}
          </a>
        ))}
      </nav>
    </>
  );
};

/** Who makes Syra, the legal pages and the code. */
export const HomeFooter = () => (
  <footer style={footer}>
    <span>
      {MAKER.prefix}
      <a href={MAKER.href} style={link}>
        {MAKER.name}
      </a>
      .
    </span>
    {FOOTER_LINKS.map(({ href, label }) => (
      <a key={href} href={href} style={link}>
        {label}
      </a>
    ))}
  </footer>
);

/** Standalone document for browsers without a running app. */
export const HomeLanding = () => (
  <div id="syra-intro">
    <main style={column}>
      <HomeIntro />
      <HomeDetails />
    </main>
    <HomeFooter />
  </div>
);
