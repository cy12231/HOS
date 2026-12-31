\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname='hos_knowledge_worker') AS create_worker \gset
\if :create_worker
\getenv worker_password HOS_KNOWLEDGE_WORKER_PASSWORD
CREATE ROLE hos_knowledge_worker LOGIN PASSWORD :'worker_password';
\endif
GRANT CONNECT ON DATABASE hos TO hos_knowledge_worker;
GRANT USAGE ON SCHEMA public TO hos_knowledge_worker;
GRANT SELECT ON knowledge_bases, knowledge_documents, knowledge_document_versions TO hos_knowledge_worker;
GRANT UPDATE ("processState", "activeGeneration") ON knowledge_document_versions TO hos_knowledge_worker;
GRANT SELECT, UPDATE ON knowledge_tasks TO hos_knowledge_worker;
GRANT SELECT, INSERT ON knowledge_chunks, knowledge_usage_events, knowledge_embeddings, knowledge_model_configs TO hos_knowledge_worker;
GRANT UPDATE (embedding) ON knowledge_embeddings TO hos_knowledge_worker;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='hos_knowledge_worker' AND
    (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin))
    OR EXISTS (SELECT FROM pg_auth_members WHERE member='hos_knowledge_worker'::regrole)
    -- 查询计划可能先计算权限再过滤模式。用表的实际 OID，避免把系统表拼成 public.pg_statistic。
    OR EXISTS (SELECT FROM pg_catalog.pg_class AS c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
        AND left(c.relname,10)<>'knowledge_'
        AND has_table_privilege('hos_knowledge_worker',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    OR has_table_privilege('hos_knowledge_worker','knowledge_messages','SELECT')
    OR has_column_privilege('hos_knowledge_worker','knowledge_document_versions','reviewState','UPDATE')
  THEN RAISE EXCEPTION '知识库任务账号权限异常'; END IF;
END $$;
COMMIT;
