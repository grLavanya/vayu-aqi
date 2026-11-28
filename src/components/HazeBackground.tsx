/** Decorative CSS-only haze layers behind the page. */
export default function HazeBackground() {
    return (
        <div className="haze-root" aria-hidden="true">
            <div className="haze-layer haze-band-top" />
            <div className="haze-layer haze-band-mid" />
            <div className="haze-layer haze-pocket-one" />
            <div className="haze-layer haze-pocket-two" />
        </div>
    );
}