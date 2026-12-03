import Card from "./Card";
import Icon from "./Icon";

/** Always-visible support contacts. */
export default function SupportContacts() {
  return (
    <Card className="contacts-card">
      <div><Icon name="heart" /><span><strong>QCU Guidance Office</strong><small>Student Affairs Building · Mon–Fri · walk in or request a follow-up below</small></span></div>
      <div>
        <Icon name="message" />
        <span><strong>NCMH Crisis Hotline</strong><small>Call <a href="tel:1553">1553</a> · Free, available 24/7</small></span>
        <a className="call-btn" href="tel:1553" aria-label="Call NCMH Crisis Hotline 1553">Call</a>
      </div>
      <p className="contacts-note">If you might be in danger or thinking of harming yourself, call 1553 or go to the nearest emergency room now.</p>
    </Card>
  );
}
