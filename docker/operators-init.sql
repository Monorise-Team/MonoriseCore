-- Logowanie operatorów Monorise (ADR-0025): osobna baza i osobne role. Role Core nie mogą się z nią nawet połączyć.
-- Baza założona przed tym plikiem dostaje go ręcznie:
--   docker exec -i monorise-core-database psql -U postgres -v ON_ERROR_STOP=1 < docker/operators-init.sql
-- Hasła tylko do pracy lokalnej i CI; na AWS role i hasła zakłada infrastruktura.
CREATE ROLE operators_owner LOGIN PASSWORD 'operators_owner';
CREATE ROLE operators_app LOGIN PASSWORD 'operators_app';
-- Konto główne RDS nie jest superużytkownikiem: bazę dla innej roli założy tylko jako jej członek
GRANT operators_owner TO CURRENT_USER;
CREATE DATABASE monorise_operators OWNER operators_owner;
CREATE DATABASE monorise_operators_test OWNER operators_owner;
REVOKE ALL ON DATABASE monorise_operators, monorise_operators_test FROM PUBLIC;
GRANT CONNECT ON DATABASE monorise_operators, monorise_operators_test TO operators_app;
\connect monorise_operators
CREATE EXTENSION IF NOT EXISTS citext;
\connect monorise_operators_test
CREATE EXTENSION IF NOT EXISTS citext;
