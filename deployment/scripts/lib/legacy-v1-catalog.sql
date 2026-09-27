-- Firma estructural de la v1 original, independiente de datos y propietarios.
-- Solo se usa cuando public tiene objetos y no existe schema_migrations.
SELECT entry FROM (
  SELECT 'COL|'||c.relname||'|'||a.attname||'|'||format_type(a.atttypid,a.atttypmod)
         ||'|'||a.attnotnull||'|'||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||'|'||a.attgenerated::text AS entry
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
   WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'OBJ|'||c.relkind::text||'|'||c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f','i','I')
  UNION ALL
  SELECT 'CON|'||c.relname||'|'||k.conname||'|'||k.contype::text||'|'||pg_get_constraintdef(k.oid)
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'IDX|'||tablename||'|'||indexname||'|'||indexdef FROM pg_indexes WHERE schemaname='public'
  UNION ALL
  SELECT 'TRG|'||c.relname||'|'||t.tgname||'|'||pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
  UNION ALL
  SELECT 'FN|'||p.proname||'|'||pg_get_function_identity_arguments(p.oid)||'|'||md5(pg_get_functiondef(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'POL|'||tablename||'|'||policyname||'|'||coalesce(permissive,'')||'|'||coalesce(roles::text,'')
         ||'|'||cmd||'|'||coalesce(qual,'')||'|'||coalesce(with_check,'')
    FROM pg_policies WHERE schemaname='public'
  UNION ALL
  SELECT 'RLS|'||relname||'|'||relkind::text||'|'||relrowsecurity||'|'||relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND relkind IN ('r','p')
  UNION ALL
  SELECT 'TYP|'||t.typname||'|'||string_agg(e.enumlabel,',' ORDER BY e.enumsortorder)
    FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid
    JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' GROUP BY t.typname
  UNION ALL
  SELECT 'SEQ|'||sequencename||'|'||data_type||'|'||start_value||'|'||increment_by
    FROM pg_sequences WHERE schemaname='public'
  UNION ALL
  SELECT 'VIEW|'||viewname||'|'||md5(definition) FROM pg_views WHERE schemaname='public'
  UNION ALL
  SELECT 'EXT|'||extname FROM pg_extension WHERE extnamespace='public'::regnamespace
) catalog ORDER BY entry;
