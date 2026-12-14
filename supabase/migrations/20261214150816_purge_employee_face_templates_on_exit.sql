CREATE OR REPLACE FUNCTION public.purge_embeddings_on_employee_exit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.exited_at IS NOT NULL AND OLD.exited_at IS NULL THEN
    DELETE FROM public.employee_face_embeddings
    WHERE tenant_id = NEW.tenant_id AND employee_id = NEW.id;
    UPDATE public.biometric_consents
    SET withdrawn_at = COALESCE(withdrawn_at, now())
    WHERE tenant_id = NEW.tenant_id AND employee_id = NEW.id
      AND consent_granted = true AND withdrawn_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS employee_exit_purges_face_templates ON public.employees;
CREATE TRIGGER employee_exit_purges_face_templates
AFTER UPDATE OF exited_at ON public.employees
FOR EACH ROW EXECUTE FUNCTION public.purge_embeddings_on_employee_exit();

REVOKE EXECUTE ON FUNCTION public.purge_embeddings_on_employee_exit() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.purge_embeddings_on_employee_exit() FROM anon, authenticated;
