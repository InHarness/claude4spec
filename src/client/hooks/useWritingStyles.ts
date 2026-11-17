import { useQuery } from '@tanstack/react-query';
import { writingStylesApi } from '../lib/api.js';

/**
 * `GET /writing-styles` — registered only with M15 (the `pages` capability), so
 * a caller in a project that may lack it passes `enabled: false` there instead
 * of firing a request that always 404s.
 */
export function useWritingStyles(enabled = true) {
  return useQuery({
    queryKey: ['writing-styles'],
    queryFn: () => writingStylesApi.get(),
    enabled,
  });
}
