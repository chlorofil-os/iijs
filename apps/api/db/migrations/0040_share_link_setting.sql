-- QUO-03: how long shared quote links last becomes a site setting.
insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('quotes.share_links', 'object', 'Days a shared quote link lasts unless the user chooses (default_days, default 7) and the most a user may choose (max_days, default 30).');
