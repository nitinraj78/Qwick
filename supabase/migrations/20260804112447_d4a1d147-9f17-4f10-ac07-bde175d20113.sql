CREATE TABLE public.reports (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  url text NOT NULL,
  normalized_url text NOT NULL,
  company_name text,
  score integer,
  report jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX reports_normalized_url_created_at_idx ON public.reports (normalized_url, created_at DESC);

GRANT SELECT ON public.reports TO anon;
GRANT SELECT ON public.reports TO authenticated;
GRANT ALL ON public.reports TO service_role;

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Saved reports are publicly readable"
  ON public.reports FOR SELECT
  TO anon, authenticated
  USING (true);