import * as React from 'react';
/** SSR-safe matchMedia hook (false on the server and first paint). */
export function useMediaQuery(query: string): boolean {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return m;
}
