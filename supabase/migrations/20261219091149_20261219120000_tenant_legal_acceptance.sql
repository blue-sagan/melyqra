-- Versioned evidence that an administrator API key accepted the current platform terms.
CREATE TABLE IF NOT EXISTS public.tenant_legal_acceptances (
    tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    api_key_hash text NOT NULL CHECK (length(api_key_hash) = 64),
    terms_version text NOT NULL,
    privacy_version text NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT now(),
    user_agent text NOT NULL DEFAULT 'unknown',
    PRIMARY KEY (tenant_id, api_key_hash)
);

CREATE INDEX IF NOT EXISTS tenant_legal_acceptances_current_idx
    ON public.tenant_legal_acceptances (tenant_id, terms_version, privacy_version);

COMMENT ON TABLE public.tenant_legal_acceptances IS
    'Records per-administrator-key acceptance of versioned Melyqra Guard Terms of Service and acknowledgement of the Privacy Policy.';

ALTER TABLE public.tenant_legal_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_legal_acceptances FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenant_legal_acceptances
    USING (tenant_id = app_current_tenant_id())
    WITH CHECK (tenant_id = app_current_tenant_id());

REVOKE ALL ON public.tenant_legal_acceptances FROM anon, authenticated;
