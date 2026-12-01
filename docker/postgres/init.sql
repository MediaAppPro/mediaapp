-- The application connects as a role that is neither a superuser nor exempt
-- from Row-Level Security, so RLS policies always apply to it.
CREATE ROLE mediaapp LOGIN PASSWORD 'mediaapp' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE mediaapp OWNER mediaapp;
