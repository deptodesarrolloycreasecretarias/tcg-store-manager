/** Cielo estrellado de fondo, solo CSS (ver styles/global.css). */
export function Starfield() {
  return (
    <div className="gg-sky" aria-hidden>
      <div className="gg-stars gg-stars--s" />
      <div className="gg-stars gg-stars--m" />
      <div className="gg-stars gg-stars--l" />
    </div>
  );
}
