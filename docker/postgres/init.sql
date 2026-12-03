-- The application connects as a role that is neither a superuser nor exempt
-- from Row-Level Security, so RLS policies always apply to it. CREATEDB is
-- for development and CI only: tests create a throwaway database each.
CREATE ROLE mediaapp LOGIN PASSWORD 'mediaapp' NOSUPERUSER NOBYPASSRLS CREATEDB;
CREATE DATABASE mediaapp OWNER mediaapp;
