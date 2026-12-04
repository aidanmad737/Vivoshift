import { useEffect, useState } from 'react';

export const MOBILE_QUERY = '(max-width: 767px)';

/** Width < 768px is "mobile" (the app's single breakpoint). */
export function useIsMobile(): boolean {
  const [m, setM] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}
