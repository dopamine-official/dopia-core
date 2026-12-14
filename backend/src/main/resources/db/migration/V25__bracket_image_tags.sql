-- Saved image tags move from {{img::address}} to [img:address], the form the AI now writes
-- (CHAT BE 4-1-3). Only character replies and first messages carry tags.
UPDATE chat_messages
SET content = regexp_replace(content, '\{\{img::([^{}\n]+)\}\}', '[img:\1]', 'g')
WHERE role = 'assistant'
  AND content LIKE '%{{img::%';
