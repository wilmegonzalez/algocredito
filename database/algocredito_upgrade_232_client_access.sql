-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;

-- Carry forward the existing branch/portfolio behavior as a removable grant.
-- A legacy Collector whose primary role lacked the restriction must not gain
-- an institution-wide portfolio when runtime stops deriving it from the code.
LOCK TABLE public.roles IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.roles NO FORCE ROW LEVEL SECURITY;

UPDATE public.roles
SET permissions = array_append(permissions, 'portfolio.assigned')
WHERE code = 'COLLECTOR' AND NOT ('portfolio.assigned' = ANY(permissions));

UPDATE public.roles
SET permissions = array_append(permissions, 'clients.scope.legacy')
WHERE cardinality(permissions) > 0 AND NOT ('*' = ANY(permissions))
  AND NOT ('clients.scope.legacy' = ANY(permissions));

UPDATE public.roles
SET permissions = array_append(array_append(permissions, 'clients.sensitive.view'), 'clients.export')
WHERE 'clients.view' = ANY(permissions)
  AND NOT ('clients.sensitive.view' = ANY(permissions))
  AND NOT ('clients.export' = ANY(permissions));

ALTER TABLE public.roles FORCE ROW LEVEL SECURITY;

-- Invoker rights preserve both the tenant and branch policies on loans.
-- Session constants are initialized once by the policy. Portfolio membership
-- includes the existing client assignment or a loan assigned to the actor.
CREATE FUNCTION public.client_scope_allows_232(
  scope text, actor uuid, authorized_branches uuid[],
  row_tenant uuid, row_id uuid, row_branch uuid, row_assignee uuid
) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE scope
    WHEN '' THEN true
    WHEN 'legacy' THEN true
    WHEN 'institution' THEN true
    WHEN 'branches' THEN row_branch = ANY(authorized_branches)
    WHEN 'own' THEN row_branch = ANY(authorized_branches) AND row_assignee = actor
    WHEN 'portfolio' THEN row_branch = ANY(authorized_branches) AND (
      row_assignee = actor OR EXISTS (
        SELECT 1 FROM public.loans l
        WHERE l.tenant_id = row_tenant AND l.client_id = row_id AND l.assigned_to = actor
          AND l.servicing_branch_id = ANY(authorized_branches)
      )
    )
    WHEN 'lookup' THEN row_branch = ANY(authorized_branches)
    WHEN 'created' THEN row_id = actor AND row_branch = ANY(authorized_branches)
    ELSE false
  END;
$$;

-- Existing tenant and branch policies still apply. The empty context is for
-- tenant-bound system transactions and pre-existing integration SQL only.
CREATE POLICY client_scope_232 ON public.clients AS RESTRICTIVE FOR ALL
USING (public.client_scope_allows_232(
  (SELECT COALESCE(current_setting('app.client_scope', true), '')),
  (SELECT NULLIF(current_setting('app.client_actor', true), '')::uuid),
  (SELECT COALESCE(string_to_array(NULLIF(current_setting('app.client_scope_branches', true), ''), ',')::uuid[], '{}'::uuid[])),
  tenant_id, id, servicing_branch_id, assigned_to
)) WITH CHECK (true);

INSERT INTO public.schema_migrations (version, name)
VALUES (232, 'client_access');

COMMIT;
