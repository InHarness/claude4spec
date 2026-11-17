import { useQuery } from '@tanstack/react-query';
import { todosApi } from '../lib/api.js';
import { useHasPages } from './useConfig.js';

export function useTodos() {
  return useQuery({
    queryKey: ['todos', 'list'],
    queryFn: () => todosApi.list(),
  });
}

export function useTodosCounts() {
  // 2.1.89: M08 is not mounted without `pages` — its routes answer 404.
  const enabled = useHasPages();
  return useQuery({
    queryKey: ['todos', 'counts'],
    queryFn: () => todosApi.counts(),
    enabled,
  });
}
