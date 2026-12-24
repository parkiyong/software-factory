-- Initialize the dedicated Hatchet engine database alongside the default `factory` database.
CREATE DATABASE hatchet;
\connect hatchet
CREATE EXTENSION IF NOT EXISTS btree_gist;
