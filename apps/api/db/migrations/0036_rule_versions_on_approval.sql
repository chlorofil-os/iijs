-- COM-02: a proposed version leaves the approved one in force. Only approved versions of a rule may not overlap;
-- the approval closes the version before it.
alter table commission.rules
  drop constraint ex_rules_series_no_overlap,
  add constraint ex_rules_series_no_overlap exclude using gist (rule_series_id with =, valid_during with &&) where (approved_at is not null);
comment on constraint ex_rules_series_no_overlap on commission.rules is 'Business rule: approved versions of one rule never overlap in time. Proposals may.';
select platform.comment_unlabelled_objects();
