// Accent-free, lower-case text in; shared by the trip sentence parser and the packing list.
const HAS_CHILDREN_PATTERN =
  /\b(co con nho|con nho|em be|tre em|tre nho|be nho|with kids?|with children|young kids?|toddler|baby|babies)\b/;
const NO_CHILDREN_PATTERN =
  /\b(khong co|khong|no|without)\s+(con nho|em be|tre em|tre nho|kids?|children)\b/;

export function mentionsChildren(normalizedText) {
  return HAS_CHILDREN_PATTERN.test(normalizedText) && !NO_CHILDREN_PATTERN.test(normalizedText);
}
