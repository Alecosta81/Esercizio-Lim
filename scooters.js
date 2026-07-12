const scooters = [
    { name: "Gino22", street: "Via Guadalametri", distance: 220, charge: "orange" },
    { name: "Mike24", street: "Via Ricciardoni", distance: 420, charge: "green" },
    { name: "Fede154", street: "Via Mentarini", distance: 490, charge: "red" },
];

function renderScooter({ name, street, distance, charge }) {
    return `
        <section>
            <input type="checkbox" name="scelta">
            <span><strong>Monopattino ${name}</strong></span>
            <p>&#8614; ${street} - a ${distance} metri da te</p>
            <p>Stato carica:</p>
            <div class="charge ${charge}"></div>
        </section>`;
}

function renderScooters(list = scooters, target = document.querySelector("main")) {
    target.innerHTML = list.map(renderScooter).join("");
}

document.addEventListener("DOMContentLoaded", () => renderScooters());
