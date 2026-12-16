import { memo, useEffect, useRef, useState, useTransition } from 'react';
import { Loader2, Search, X } from 'lucide-react';

interface SearchBarProps {
  externalQuery: string;
  loading: boolean;
  onDebouncedQueryChange: (q: string) => void;
  onSubmitSearch: (q: string) => void;
  onClear: () => void;
}

export const SearchBar = memo(function SearchBar({
  externalQuery,
  loading,
  onDebouncedQueryChange,
  onSubmitSearch,
  onClear,
}: SearchBarProps) {
  const [draft, setDraft] = useState(externalQuery);
  const [, startTransition] = useTransition();
  const debounceRef = useRef<number | null>(null);
  const lastEmittedRef = useRef(externalQuery);

  useEffect(() => {
    if (externalQuery !== lastEmittedRef.current) {
      lastEmittedRef.current = externalQuery;
      setDraft(externalQuery);
    }
  }, [externalQuery]);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const handleChange = (val: string) => {
    setDraft(val);
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
    }
    const delay = val.trim().length === 0 ? 40 : 180;
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      lastEmittedRef.current = val;
      startTransition(() => {
        onDebouncedQueryChange(val);
      });
    }, delay);
  };

  const handleClear = () => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setDraft('');
    lastEmittedRef.current = '';
    onClear();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (debounceRef.current !== null) {
          window.clearTimeout(debounceRef.current);
          debounceRef.current = null;
        }
        lastEmittedRef.current = draft;
        onDebouncedQueryChange(draft);
        onSubmitSearch(draft);
      }}
      className="flex-1 max-w-md mx-1"
    >
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          placeholder="Search Hindi Movies, Series..."
          aria-label="Search streams"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="w-full min-h-[38px] md:min-h-[40px] rounded-full border border-white/[0.1] bg-zinc-900/95 pl-9 pr-14 text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
        />
        {draft.trim().length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear search"
            className="absolute right-8 inline-flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        {draft.trim().length >= 2 && (
          <button
            type="submit"
            disabled={loading}
            aria-label="Search Online"
            title="Search Online"
            className="absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    </form>
  );
});
