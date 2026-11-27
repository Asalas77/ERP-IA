# Crea (o recrea) la base "erpia" en un PostgreSQL local, sin Docker. psql pide una vez la clave del superusuario.
# Uso (desde C:\app\ERP-IA):  powershell -ExecutionPolicy Bypass -File infra\db\setup-local.ps1
# Después aplica las migraciones con:  npm run migrate
# ATENCIÓN: borra la base "erpia" y los roles "erpia_app" y "erpia_owner" si ya existen.
param(
  [string]$Psql = "C:\Program Files\PostgreSQL\18\bin\psql.exe",
  [string]$SuperUser = "postgres",
  [int]$Port = 5432
)
$ErrorActionPreference = "Stop"
$roles = (Join-Path $PSScriptRoot "00-roles.sql") -replace '\\', '/'

$script = @"
\set ON_ERROR_STOP on
DROP DATABASE IF EXISTS erpia;
DROP ROLE IF EXISTS erpia_app;
DROP ROLE IF EXISTS erpia_owner;
CREATE ROLE erpia_owner LOGIN PASSWORD 'erpia_owner';
\i '$roles'
CREATE DATABASE erpia OWNER erpia_owner;
"@

$script | & $Psql -h localhost -p $Port -U $SuperUser -d postgres
if ($LASTEXITCODE -ne 0) { throw "Falló la creación de la base" }
Write-Host "Listo: base erpia en localhost:$Port. Ajusta DATABASE_URL y MIGRATION_DATABASE_URL en apps/api/.env y corre: npm run migrate"
