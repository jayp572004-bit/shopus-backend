
let Fetchprofileseller = async (req, res) => {
    try {
        let seller = req.user
        console.log(seller);

        return res.status(200).send({ status: true, message: "seller profile fetched successfully.", seller })

    } catch (error) {
        console.log(error);

    }
}



module.exports = { Fetchprofileseller }