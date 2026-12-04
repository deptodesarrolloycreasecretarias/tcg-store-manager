-- El preset Bandai agrega el enfrentamiento directo después de OOMW%: con 4
-- jugadores y 3 rondas los dos 2-1 empataban en todo y compartían el 1.er lugar.
-- Se aplica a los torneos con el preset Bandai sin modificar. Los terminados se
-- recalculan al abrir la BD (posiciones y puntos de ranking; los premios ya
-- pagados no se tocan): ver tournaments::fixups.
CREATE TABLE torneos_recalcular (
    torneo_id INTEGER PRIMARY KEY REFERENCES torneos (id) ON DELETE CASCADE
);

INSERT INTO torneos_recalcular (torneo_id)
SELECT id FROM torneos
WHERE estado = 'FINISHED'
  AND json_extract(config, '$.tiebreakPreset') = 'BANDAI'
  AND json_extract(config, '$.tiebreak.order') = '["OMW","OOMW"]';

UPDATE torneos
SET config = json_set(config, '$.tiebreak.order', json('["OMW","OOMW","HEAD_TO_HEAD"]'))
WHERE json_extract(config, '$.tiebreakPreset') = 'BANDAI'
  AND json_extract(config, '$.tiebreak.order') = '["OMW","OOMW"]';

UPDATE plantillas_torneo
SET config = json_set(config, '$.tiebreak.order', json('["OMW","OOMW","HEAD_TO_HEAD"]'))
WHERE json_valid(config)
  AND json_extract(config, '$.tiebreakPreset') = 'BANDAI'
  AND json_extract(config, '$.tiebreak.order') = '["OMW","OOMW"]';
