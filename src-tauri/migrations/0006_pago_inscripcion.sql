-- Método de pago de cada inscripción. El efectivo es el medio principal; el crédito
-- de la tienda es opcional. NULL = torneo sin costo (o inscripción anterior sin cobro).
--   CASH   pagó en efectivo (no toca el saldo del cliente)
--   CREDIT se descontó de sus créditos (operación INSCRIPCION)
--   FREE   cortesía / sin cobro
ALTER TABLE inscripciones ADD COLUMN metodo_pago TEXT
    CHECK (metodo_pago IS NULL OR metodo_pago IN ('CASH', 'CREDIT', 'FREE'));
-- Importe cobrado en centésimos (efectivo o crédito); 0 si fue cortesía o gratis.
ALTER TABLE inscripciones ADD COLUMN importe_c INTEGER NOT NULL DEFAULT 0;

UPDATE inscripciones
SET metodo_pago = 'CREDIT',
    importe_c = -(SELECT o.total_c FROM operaciones o WHERE o.id = inscripciones.operacion_inscripcion_id)
WHERE operacion_inscripcion_id IS NOT NULL;
UPDATE inscripciones SET metodo_pago = 'FREE' WHERE exento = 1 AND metodo_pago IS NULL;
