-- Logo de la tienda (opcional). Si no hay, la app muestra el logo genérico de
-- TCG Store Manager. Va en la BD para que los respaldos lo incluyan.
CREATE TABLE tienda_logo (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    mime           TEXT    NOT NULL,
    actualizado_en TEXT    NOT NULL,
    datos          BLOB    NOT NULL
);
