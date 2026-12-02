-- Align existing default workflow colors without overwriting custom colors.
UPDATE "ProjectTaskStatus"
SET color = CASE category
    WHEN 'IN_PROGRESS' THEN '#2563eb'
    WHEN 'IN_REVIEW' THEN '#9333ea'
    WHEN 'BLOCKED' THEN '#d97706'
    WHEN 'DONE' THEN '#16a34a'
END
WHERE "isDefault" AND color = '#64748b' AND category <> 'TODO';
